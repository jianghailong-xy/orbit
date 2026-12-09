// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { MANAGED_RUNNER_COPY, MANAGED_RUNNER_NEXT_TRY_COPY, managedRunnerDisplay, managedRunnerNextTry, type ManagedRunnerDisplay, type ManagedRunnerStatus } from '@orbit/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The managed runner's state as the web draws it, from the server state samples every client is
 * rendered from (src/shared/src/managed-runner-states.fixture.json — the apiserver derives each
 * status in it from its own stored inputs). Each status goes through the web's own reading of it,
 * and what reaches the page is held to the words and actions the fixture gives that state.
 */

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: vi.fn(),
}));
const toast = { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() };
vi.mock('../lib/toast', () => ({ useToast: () => toast }));

const { api, ApiError } = await import('../api');
const apiMock = vi.mocked(api);
const { MODEL_UNAVAILABLE_COPY, ManagedRunnerNotice } = await import('./ManagedRunnerNotice');
const { encodeId } = await import('../lib/idCodec');

const fixture = JSON.parse(
  readFileSync(resolve(process.cwd(), '../shared/src/managed-runner-states.fixture.json'), 'utf8'),
) as { states: { name: string; status: ManagedRunnerStatus; display: ManagedRunnerDisplay | null }[] };
const state = (name: string) => fixture.states.find((c) => c.name === name)!.status;

let container: HTMLDivElement;
let root: Root | null = null;
let client: QueryClient;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  apiMock.mockReset();
  for (const fn of Object.values(toast)) fn.mockReset();
});

afterEach(async () => {
  if (root) {
    const mounted = root;
    root = null;
    await act(async () => mounted.unmount());
  }
  container?.remove();
});

async function render(status: ManagedRunnerStatus): Promise<void> {
  if (root) {
    const mounted = root;
    root = null;
    await act(async () => mounted.unmount());
    container.remove();
  }
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const display = managedRunnerDisplay(status)!;
  await act(async () => {
    root!.render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <ManagedRunnerNotice managed={{ status, display }} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
}

const notice = () => container.querySelector<HTMLElement>('.managed-runner-notice')!;
const button = (label: string) =>
  [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === label);
async function press(element: HTMLElement): Promise<void> {
  await act(async () => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe('every server state sample, drawn', () => {
  it('says each state in the fixture’s words, with exactly the actions it allows', async () => {
    const drawn = fixture.states.filter(({ display }) => display);
    expect(drawn.length).toBeGreaterThan(10);
    for (const { name, status, display } of drawn) {
      await render(status);
      const expected = display!;
      expect(notice().dataset.kind, name).toBe(expected.kind);
      // A runner with no model is said in the web's words (board free-model-trial/04 ②); the fixture keeps the
      // natives' until their boards.
      const noModel = expected.kind === 'modelUnavailable';
      expect(notice().querySelector('.managed-runner-notice-title')?.textContent, name).toBe(noModel ? MODEL_UNAVAILABLE_COPY.title : expected.title);
      expect(notice().querySelector('.managed-runner-notice-detail')?.textContent, name).toBe(noModel ? MODEL_UNAVAILABLE_COPY.detail : expected.detail);
      // Retry now while an automatic try is scheduled anyway; Retry otherwise.
      const retryLabel = managedRunnerNextTry(status) ? MANAGED_RUNNER_NEXT_TRY_COPY.retryNow : MANAGED_RUNNER_COPY.retry;
      expect(!!button(retryLabel), `${name}: ${retryLabel}`).toBe(expected.retry);
      expect(!!button(MANAGED_RUNNER_COPY.ensure), `${name}: Set up`).toBe(expected.ensure);
      // With no Connect a model to open here, the way is the runner's own page, by its name.
      const signIn = [...container.querySelectorAll('a')].find((a) => a.textContent === 'Open Orbit Cloud');
      expect(!!signIn, `${name}: Open Orbit Cloud`).toBe(expected.signIn);
      if (signIn) expect(signIn.getAttribute('href')).toBe(`/settings/machines/${encodeId(status.runnerId!)}`);
      // A state that moves by itself shows it is moving; none of them is an endless spinner on its own.
      expect(!!notice().querySelector('.orbit-spinner'), `${name}: moving`).toBe(expected.moving);
      // No state of a managed runner points anybody at registering a machine.
      expect(container.textContent?.toLowerCase(), name).not.toContain('register');
    }
  });

  it('draws the seven states the clients were asked for, among them a failure with Retry', async () => {
    for (const [name, title] of [
      ['preparing: provisioning, retrying a transient error', 'Preparing your managed runner'],
      ['waiting for capacity before the first start', 'Waiting for capacity'],
      ['available', 'Managed runner ready'],
      ['sleeping', 'Managed runner asleep'],
      ['waking: a message asked the sleeping runner', 'Waking your managed runner'],
      ['failed: retryable', 'Managed runner failed'],
      ['removed', 'Managed runner removed'],
    ] as const) {
      await render(state(name));
      expect(notice().querySelector('.managed-runner-notice-title')?.textContent, name).toBe(title);
    }
    expect(button(MANAGED_RUNNER_COPY.retry)).toBeUndefined();
    await render(state('failed: retryable'));
    expect(button(MANAGED_RUNNER_COPY.retry)).toBeDefined();
  });

  it('shows a stopped runner\'s cause, attempt and next automatic try, with Retry now', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-09T08:00:00.000Z'));
    try {
      await render(state('failed: kept running out of memory, its slow retry scheduled'));
      expect(notice().dataset.kind).toBe('failed');
      expect(notice().querySelector('.managed-runner-notice-detail')?.textContent).toMatch(/^The runner kept running out of memory/);
      const at = new Date('2026-10-09T08:30:00.000Z').toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
      expect(notice().querySelector('.managed-runner-notice-next')?.textContent).toBe(`Attempt 6 · next automatic try at ${at}`);
      expect(button('Retry now')).toBeDefined();

      await render(state('failed: kept filling its temporary storage, its slow retry due'));
      expect(notice().querySelector('.managed-runner-notice-detail')?.textContent).toMatch(/^The runner kept filling its temporary storage/);
      expect(notice().querySelector('.managed-runner-notice-next')?.textContent).toBe('Attempt 7 · next automatic try as soon as work is waiting');

      await render(state('waking: restarting after it filled its temporary storage, its next try scheduled'));
      expect(notice().querySelector('.managed-runner-notice-detail')?.textContent).toMatch(/^The runner filled its temporary storage/);
      expect(notice().querySelector('.managed-runner-notice-next')?.textContent).toMatch(/^Attempt 2 · next automatic try at /);

      // FAILED with no next try: the cause and Retry, no next-try line.
      await render(state('failed: kept running out of memory'));
      expect(notice().querySelector('.managed-runner-notice-next')).toBeNull();
      expect(button(MANAGED_RUNNER_COPY.retry)).toBeDefined();
      // Asleep is no stop: no next-try line, and it reads as asleep.
      await render(state('sleeping'));
      expect(notice().querySelector('.managed-runner-notice-next')).toBeNull();
      expect(notice().querySelector('.managed-runner-notice-title')?.textContent).toBe('Managed runner asleep');
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows a reason it has never heard of by the server’s own sentence', async () => {
    await render(state('failed: a reason this client does not know'));
    expect(notice().querySelector('.managed-runner-notice-detail')?.textContent).toBe('A newer server says why in its own words.');
    expect(button(MANAGED_RUNNER_COPY.retry)).toBeUndefined();
  });
});

describe('the actions call the server', () => {
  it('Retry posts the retry with the revision it read and a fresh idempotency key, and shows the answer', async () => {
    const failed = state('failed: retryable');
    const answer = { ...state('preparing: requested'), revision: failed.revision + 1 };
    apiMock.mockImplementation((async (path: string) => {
      if (path === '/managed-runner/retry') return answer;
      throw new Error(`unexpected ${path}`);
    }) as typeof api);
    await render(failed);
    await press(button(MANAGED_RUNNER_COPY.retry)!);

    expect(apiMock).toHaveBeenCalledTimes(1);
    const [path, options] = apiMock.mock.calls[0] as [string, { method: string; body: { idempotencyKey: string; revision: number } }];
    expect(path).toBe('/managed-runner/retry');
    expect(options.method).toBe('POST');
    expect(options.body.revision).toBe(failed.revision);
    expect(options.body.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(client.getQueryData(['managed-runner'])).toEqual(answer);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('a refused Retry says the server’s reason and reads the status again', async () => {
    apiMock.mockImplementation((async (path: string) => {
      if (path === '/managed-runner/retry') {
        throw new ApiError('The managed runner moved on: read it again.', 409, 'MANAGED_RUNNER_REVISION_CONFLICT');
      }
      throw new Error(`unexpected ${path}`);
    }) as typeof api);
    await render(state('failed: retryable'));
    await press(button(MANAGED_RUNNER_COPY.retry)!);
    expect(toast.error).toHaveBeenCalledWith("Couldn't retry the managed runner", 'The managed runner moved on: read it again.');
  });

  it('Set up posts the ensure, with an idempotency key and nothing else', async () => {
    apiMock.mockImplementation((async (path: string) => {
      if (path === '/managed-runner/ensure') return state('preparing: requested');
      throw new Error(`unexpected ${path}`);
    }) as typeof api);
    await render(state('no mapping, offered'));
    await press(button(MANAGED_RUNNER_COPY.ensure)!);

    const [path, options] = apiMock.mock.calls[0] as [string, { method: string; body: Record<string, unknown> }];
    expect(path).toBe('/managed-runner/ensure');
    expect(options.method).toBe('POST');
    expect(Object.keys(options.body)).toEqual(['idempotencyKey']);
    expect(client.getQueryData(['managed-runner'])).toEqual(state('preparing: requested'));
  });

  it('an account the server gives none to is told so, and offered no Set up', async () => {
    await render(state('no mapping, account not eligible'));
    expect(notice().querySelector('.managed-runner-notice-detail')?.textContent).toBe(
      state('no mapping, account not eligible').reason!.message,
    );
    expect(state('no mapping, account not eligible').reason!.code).toBe('MANAGED_RUNNER_NOT_ELIGIBLE');
    expect(button(MANAGED_RUNNER_COPY.ensure)).toBeUndefined();
  });
});
