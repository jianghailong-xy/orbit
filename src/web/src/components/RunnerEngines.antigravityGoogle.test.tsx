// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentProvider } from '@orbit/shared';
import { api } from '../api';
import { currentProviderChoice, engineProviders } from '../lib/sessionProviderChoices';
import { MachineEngines } from './RunnerEngines';
import { EngineRows } from './RunnerEngines.test-rows';
import { clickRunnerMenuItem } from './RunnerEngines.test-helpers';
import { probeReportsSignedIn } from './RunnerSignIn';
import { AuthErrorCtx, Transcript } from './Transcript';
import type { Runner } from './TasksSidePanel';

vi.mock('../api', async (original) => ({ ...(await original<typeof import('../api')>()), api: vi.fn() }));
const fixtures = JSON.parse(readFileSync('../../docs/evidence/antigravity-google-login/clients/fixtures.json', 'utf8')) as Record<string, Runner>;
// The fixtures were captured in 2026-10, so their buckets' resets have passed and would read as fresh
// windows (0% used): move each a day ahead, to test the readings themselves.
for (const runner of Object.values(fixtures)) {
  for (const bucket of runner.engines?.flatMap((engine) => engine.planUsage?.buckets ?? []) ?? []) {
    if (bucket.resetTime) bucket.resetTime = new Date(Date.now() + 24 * 3600_000).toISOString();
  }
}

function wrap(child: React.ReactNode, runner: Runner) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(['runners'], [runner]);
  return <QueryClientProvider client={client}><MemoryRouter>{child}</MemoryRouter></QueryClientProvider>;
}

describe('Antigravity Google login across client surfaces', () => {
  beforeEach(() => {
    vi.mocked(api).mockResolvedValue({ status: null });
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); });

  function row(state: string) {
    const container = document.createElement('div');
    container.innerHTML = renderToStaticMarkup(wrap(<EngineRows />, fixtures[state]));
    return container.querySelector('[data-engine="antigravity"]')!;
  }
  /** The rows the runner's own page draws (MachineEngines, as RunnerDetailPage holds them), with every
   *  group of accounts folded, as the card's start. */
  const machinePage = (runner: Runner) => (
    <MachineEngines runner={runner} signIn={null} onSignIn={() => {}} openAccounts={[]} onFoldAccounts={() => {}} machinePage />
  );
  function machineRow(runner: Runner) {
    const container = document.createElement('div');
    container.innerHTML = renderToStaticMarkup(wrap(machinePage(runner), runner));
    return container.querySelector('[data-engine="antigravity"]')!;
  }

  it('offers Google sign-in with a linked terms warning when signed out', () => {
    const rendered = row('signed-out');
    expect(rendered.textContent).toContain('Signed out');
    // Its button reads like every engine's; the panel it opens is the one that names Google.
    expect([...rendered.querySelectorAll('.re-act button')].map((b) => b.textContent)).toContain('Sign in');
    expect(rendered.textContent).not.toContain('Sign in with Google');
    // The terms sit in line with the row's note, at its size (.re-google-terms).
    expect(rendered.querySelector('.re-login-note.re-google-terms .rsi-hint')).not.toBeNull();
    expect(rendered.textContent).toContain('personal account sign-in through third-party tools; your account may be suspended.');
    expect(rendered.querySelector('a')?.getAttribute('href')).toBe('https://antigravity.google/terms');
  });

  it('shows the one Google account as signed in, each bucket\'s share used and reset, and re-login', () => {
    const rendered = row('google');
    // One Google account reads as one account of any other engine does: signed in, nothing beside
    // its version to say which kind.
    expect(rendered.textContent).not.toContain('Google account');
    expect(rendered.textContent).toContain('Weekly28%');
    expect(rendered.textContent).toContain('5-hour82%');
    expect(rendered.querySelectorAll('.re-reset')).toHaveLength(2);
    expect(rendered.querySelector('[aria-label="More actions"]')).not.toBeNull();
    // The runner's own page draws the same row.
    expect(machineRow(fixtures.google).textContent).toBe(rendered.textContent);
  });

  // `older-server` is a Windows runner as a server from before the Windows sign-in still describes it
  // (`unsupported_platform`): a runner an update fixes, like `old`, and never "not supported".
  it.each(['older-server', 'old'])('gates %s runners without offering Google sign-in', (state) => {
    const rendered = row(state);
    expect(rendered.textContent).toContain('Update this runner to sign in with Google.');
    expect(rendered.textContent).not.toContain('not supported');
    expect(rendered.textContent).not.toContain('Sign in with Google');
    expect(rendered.querySelector('[aria-label="More actions"]')).toBeNull();
  });

  it('keeps old runners visible on the runner page when they have not reported Antigravity', () => {
    // How the control plane describes a runner too old for Antigravity (runner-antigravity.spec.ts).
    const runner = {
      ...fixtures.old,
      antigravity: { supported: false, installed: null, version: null, envKeyAvailable: false, authSource: null, googleLogin: 'needs_update' as const },
      engines: [{ engine: 'claude' as const, installed: true, auth: 'yes' as const }],
    };
    const rendered = machineRow(runner);
    expect(rendered.textContent).toContain('Antigravity');
    expect(rendered.textContent).toContain('Update runner');
    expect(rendered.textContent).toContain('Update this runner to sign in with Google.');
    expect(rendered.textContent).not.toContain('Sign in with Google');
    expect(rendered.querySelector('button')).toBeNull();
  });

  it.each(['older-server', 'old'])('preserves the env-key identity and %s Google-login guidance on the runner page', (state) => {
    const runner = structuredClone(fixtures['env-key']);
    runner.antigravity!.googleLogin = fixtures[state].antigravity!.googleLogin;
    for (const view of [machinePage(runner), <EngineRows />]) {
      const html = renderToStaticMarkup(wrap(view, runner));
      expect(html).toContain('env key');
      expect(html).toContain('Update this runner to sign in with Google.');
      expect(html).not.toContain('remaining');
      expect(html).not.toContain('Sign in with Google');
      expect(html).not.toContain('aria-label="More actions"');
    }
  });

  it('prioritizes an explicitly missing CLI over Google authentication on both runner surfaces', () => {
    const runner = structuredClone(fixtures['signed-out']);
    runner.engines![0].installed = false;
    runner.antigravity!.installed = false;
    const html = renderToStaticMarkup(wrap(<EngineRows />, runner));
    const container = document.createElement('div');
    container.innerHTML = html;
    const rendered = container.querySelector('[data-engine="antigravity"]')!;
    expect(rendered.textContent).toContain('Not installed');
    expect(rendered.textContent).toContain('Install');
    expect(rendered.textContent).not.toContain('Sign in with Google');
    for (const antigravity of [runner.antigravity, undefined]) {
      const machine = machineRow({ ...runner, antigravity });
      expect(machine.textContent).toContain('Not installed');
      expect(machine.textContent).toContain('Install');
      expect(machine.textContent).not.toContain('Update runner');
      expect(machine.textContent).not.toContain('Sign in with Google');
    }
  });

  it('keeps the env-key explanation and never treats unknown as signed in', () => {
    expect(row('env-key').textContent).toContain('env key · runs on your Gemini key');
    // On the machine's Gemini key, naming Google is what tells this sign-in from the key.
    expect([...row('env-key').querySelectorAll('.re-act button')].map((b) => b.textContent)).toContain('Sign in with Google');
    const unknown = row('unknown');
    expect(unknown.textContent).toContain('Couldn’t check');
    // No sign-in on the row: the check got no answer, so nothing says the account is out. The action
    // stays in More for the case the login really is gone.
    expect([...unknown.querySelectorAll('button')].map((b) => b.textContent?.trim()))
      .not.toEqual(expect.arrayContaining([expect.stringMatching(/^Sign in/)]));
    expect(unknown.querySelector('[aria-label="More actions"]')).not.toBeNull();
    expect(unknown.textContent).not.toContain('remaining');
    const machine = machineRow(fixtures.unknown);
    expect(machine.textContent).toContain('Couldn’t check');
    expect(machine.textContent).not.toContain('Google account');
    expect(machine.textContent).not.toContain('Signed in');
    expect(probeReportsSignedIn([fixtures['env-key']], fixtures.google.id, 'antigravity')).toBe(false);
    expect(probeReportsSignedIn([fixtures.google], fixtures.google.id, 'antigravity')).toBe(true);
  });

  it('shows nothing left as spent, preserves buckets and suppresses signed-out quota', () => {
    const r = structuredClone(fixtures.google);
    r.engines![0].planUsage!.buckets![0].remainingFraction = 0;
    const html = renderToStaticMarkup(wrap(<EngineRows />, r));
    expect(html).toContain('Weekly</b><span>100%');
    expect(html).toContain('Spent');
    r.engines![0].auth = 'no';
    expect(renderToStaticMarkup(wrap(<EngineRows />, r))).not.toContain('100%');
  });

  it('offers the Google account in the selector and blocks a lapsed login while Gemini keys still work', () => {
    const choices = (r: Runner) =>
      engineProviders(AgentProvider.ANTIGRAVITY, {
        configured: [{ slug: 'gemini-key', label: 'Gemini', runtime: 'antigravity', presetSlug: 'gemini', models: [], engines: ['antigravity', 'opencode'] }],
        engineHealth: r.engines,
        antigravity: r.antigravity,
      });
    expect(choices(fixtures.google).find(c => c.slug === 'antigravity')).toMatchObject({ kind: 'login', labelDetail: 'Google account' });
    expect(choices(fixtures.expired).find(c => c.slug === 'antigravity')).toMatchObject({ unavailable: 'Not signed in', fixEngine: 'antigravity' });
    expect(choices(fixtures.expired).find(c => c.slug === 'gemini-key')?.unavailable).toBeUndefined();
    const signedOut = structuredClone(fixtures.google);
    signedOut.engines![0].auth = 'no';
    expect(choices(signedOut).find(c => c.slug === 'antigravity')?.unavailable).toBe('Not signed in');
    expect(choices(fixtures['env-key']).find(c => c.slug === 'antigravity')?.labelDetail).toBe('env key');
    expect(currentProviderChoice(AgentProvider.ANTIGRAVITY, 'antigravity', [], { configured: [], antigravity: fixtures.expired.antigravity }).unavailable).toBe('Not signed in');
  });

  it('puts the Google sign-in button and warning on an unauthenticated transcript card', () => {
    const html = renderToStaticMarkup(wrap(<AuthErrorCtx.Provider value={{ provider: 'antigravity', runnerId: fixtures.google.id, googleLogin: 'available' }}>
      <Transcript events={[{ seq: 1, type: 'error', payload: { message: 'Failed to authenticate: Antigravity is not signed in — sign in with Google.' } }]} />
    </AuthErrorCtx.Provider>, fixtures['signed-out']));
    expect(html).toContain('Antigravity needs authentication');
    expect(html).toContain('Sign in with Google');
    expect(html).toContain('https://antigravity.google/terms');
    expect(html).not.toContain('Antigravity needs a Gemini API key');
  });

  it.each(['signed-out', 'google'])('submits the pasted Google authorization code from the %s row', async (state) => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const popup = { document: { write: vi.fn(), close: vi.fn() }, location: { replace: vi.fn() }, close: vi.fn() };
    vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window);
    vi.mocked(api).mockImplementation(async (path, options) => (path.endsWith('/login') || path.endsWith('/login/code')) && options?.method === 'POST'
      ? { status: 'awaiting_code', engine: 'antigravity', url: 'https://example.test/authorize' } : { status: null });
    try {
      await act(async () => { root.render(wrap(<EngineRows />, fixtures[state])); });
      const engineRow = container.querySelector<HTMLElement>('[data-engine="antigravity"]')!;
      if (state === 'google') await clickRunnerMenuItem(engineRow, 'Re-sign in');
      // By its words: a runner that keeps Google accounts puts Add account first.
      else await act(async () => [...engineRow.querySelectorAll<HTMLButtonElement>('.re-act button')].find((b) => b.textContent === 'Sign in')!.click());
      // The row's press starts it, and opens no tab: the card offers the page once its link is there.
      await vi.waitFor(() => expect(vi.mocked(api)).toHaveBeenCalledWith(`/runners/${fixtures.google.id}/login`, { method: 'POST', body: { engine: 'antigravity' } }));
      await vi.waitFor(() => expect(container.querySelector('.rsi-input')).not.toBeNull());
      expect(window.open).not.toHaveBeenCalled();
      expect(container.querySelector<HTMLAnchorElement>('a.rsi-open')?.getAttribute('href')).toBe('https://example.test/authorize');
      const input = container.querySelector<HTMLInputElement>('.rsi-input')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'google-authorization-code');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => container.querySelector<HTMLButtonElement>('.rsi-form .rsi-btn')!.click());
      await vi.waitFor(() => expect(vi.mocked(api)).toHaveBeenCalledWith(`/runners/${fixtures.google.id}/login/code`, { method: 'POST', body: { code: 'google-authorization-code' } }));
      await vi.waitFor(() => expect(container.textContent).toContain('Signing in with your code…'));
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });
});
