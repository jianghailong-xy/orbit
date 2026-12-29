// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ProjectIntegrationLogEntry } from '@orbit/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import { isFailureLine, LandingStepOutput, landingStepLines } from './LandingStepOutput';

vi.mock('../api', () => ({ api: vi.fn() }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const apiMock = vi.mocked(api);
const entry = (seq: number, text: string, over: Partial<ProjectIntegrationLogEntry> = {}): ProjectIntegrationLogEntry => ({
  jobId: 'J', claim: 1, round: 1, check: { name: 'LANDING_CHECK', index: 1 }, seq, text, truncatedBytes: 0,
  at: '2026-12-29T02:00:00.000Z', ...over,
});

describe('landingStepLines', () => {
  it('joins chunks cut mid-line, keeps colours, and keeps what a progress line last said', () => {
    expect(landingStepLines([entry(0, '==> gate'), entry(1, 'way\r\n\x1b[32mok\x1b[0m\n10%\r90%\n')]))
      .toEqual({ lines: ['==> gateway', '\x1b[32mok\x1b[0m', '90%'], earlier: false });
  });

  it('puts back the escape local-ci dropped from its progress lines, and leaves other brackets alone', () => {
    expect(landingStepLines([entry(0, '    javascript 60s: [32m✓[39m a[0] rate(x[5m])\n')]).lines)
      .toEqual(['    javascript 60s: \x1b[32m✓\x1b[39m a[0] rate(x[5m])']);
  });

  it('starts after a dropped middle, and says earlier lines are missing', () => {
    expect(landingStepLines([entry(0, 'head\n'), entry(9, 'tail\n', { truncatedBytes: 500 })]))
      .toEqual({ lines: ['tail'], earlier: true });
  });

  it('shows the newest run only, and nothing for no output', () => {
    expect(landingStepLines([entry(0, 'first try\n'), entry(0, 'second try\n', { claim: 2 })]).lines).toEqual(['second try']);
    expect(landingStepLines([])).toEqual({ lines: [], earlier: false });
  });
});

describe('LandingStepOutput', () => {
  let root: Root;
  let host: HTMLElement;
  let qc: QueryClient;
  const draw = (running: boolean, ended: { failed?: boolean; exitCode?: number } = {}) => act(async () => {
    root.render(
      <QueryClientProvider client={qc}><LandingStepOutput sessionId="S" jobId="J" running={running} {...ended} /></QueryClientProvider>,
    );
  });
  const settle = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

  beforeEach(() => {
    vi.useFakeTimers();
    apiMock.mockReset();
    qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    host = document.createElement('div');
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    vi.useRealTimers();
  });

  it('reads every page, follows from the last one, and stops when the check ends', async () => {
    let tail = [entry(1, '\x1b[33mtwo\x1b[39m\n')];
    apiMock.mockImplementation(async (path: string) => (path.includes('cursor=c1')
      ? { jobId: 'J', entries: tail, nextCursor: null }
      : { jobId: 'J', entries: [entry(0, 'one\n')], nextCursor: 'c1' }));
    await draw(true);
    await settle(10);
    expect([...host.querySelectorAll('.job-out-line')].map((l) => l.textContent)).toEqual(['one', 'two']);
    expect(host.querySelector('.ansi-fg-3')?.textContent).toBe('two');
    expect(host.textContent).not.toContain('checked every');
    expect(apiMock.mock.calls.map(([path]) => path)).toEqual([
      '/sessions/S/landing/log?jobId=J', '/sessions/S/landing/log?jobId=J&cursor=c1',
    ]);

    tail = [...tail, entry(2, 'three\n')];
    apiMock.mockClear();
    await settle(5_100);
    expect([...host.querySelectorAll('.job-out-line')].map((l) => l.textContent)).toEqual(['one', 'two', 'three']);
    expect(apiMock.mock.calls.map(([path]) => path)).toEqual(['/sessions/S/landing/log?jobId=J&cursor=c1']);

    await draw(false);
    await settle(10);
    apiMock.mockClear();
    await settle(60_000);
    expect(apiMock).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain('Live');
  });

  it('shortens the landing folder, and says when a silent check last printed', async () => {
    const folder = '/root/.orbit/worktrees/_integrate-42a0dd92-7b99-469e-8d87-5294510751a7';
    vi.setSystemTime(new Date('2026-12-29T02:00:30.000Z'));
    apiMock.mockResolvedValue({ jobId: 'J', entries: [entry(0, `from src/web = ${folder}/src/index.js\n`)], nextCursor: null });
    await draw(true);
    await settle(10);
    expect(host.querySelector('.job-out-line')?.textContent).toBe('from src/web = …/src/index.js');
    expect(host.querySelector('.landing-term-path')?.getAttribute('title')).toBe(folder);
    expect(host.querySelector('.landing-term-foot')?.textContent).toBe('Live');
    await settle(24 * 60_000);
    expect(host.querySelector('.landing-term-foot')?.textContent).toMatch(/^Live · last line 24\s?m/);
  });

  it('marks and counts failure lines only once the check failed', async () => {
    apiMock.mockResolvedValue({ jobId: 'J', entries: [entry(0, 'FAIL a.test.ts\nok\nAssertionError: 3\n')], nextCursor: null });
    await draw(false, { exitCode: 0 });
    await settle(10);
    expect(host.querySelectorAll('.is-bad').length).toBe(0);
    await draw(false, { failed: true, exitCode: 1 });
    expect([...host.querySelectorAll('.job-out-line.is-bad')].map((l) => l.textContent)).toEqual(['FAIL a.test.ts', 'AssertionError: 3']);
    expect(host.querySelector('.landing-term-foot')?.textContent).toBe('exit 12 failure lines');
    expect([' FAIL  x', '--- FAIL: TestA', 'not ok 3', 'src error', 'a.ts(1,2): error TS2322: no', 'error TS2322: no', '0 errors: none'].map(isFailureLine))
      .toEqual([true, true, true, false, false, true, false]);
  });

  it('says there is none yet, and when it cannot be read', async () => {
    apiMock.mockResolvedValue({ jobId: 'J', entries: [], nextCursor: null });
    await draw(true);
    await settle(10);
    expect(host.textContent).toContain('No output yet.');
    apiMock.mockRejectedValue(new Error('no'));
    await settle(5_100);
    expect(host.textContent).toContain("Can't read the output.");
  });
});
