// @vitest-environment jsdom
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { createTranslator, SELF_UPDATE_NOW_V1, type RunnerLoginState } from '@orbit/shared';
import { messages } from '@orbit/shared/i18n/zh-Hans';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { codexResetCard } from '../lib/codexResetCredit';
import { resetBlock, resetRunner } from '../lib/codexResetCredit.fixtures';
import { LocaleProvider, UI_LANGUAGE_STORAGE_KEY } from '../lib/locale';
import { AccountPauseActions, AccountPauseStatus } from './AccountPause';
import { AccountPausedCard, accountPausedText } from './AccountPausedCard';
import { ClaudeHistoryOffer } from './ClaudeHistoryOffer';
import { CodexResetConfirm, CodexResetCreditCard, type CodexResetCreditState } from './CodexResetCredit';
import { DshRunnerStatus } from './DshRunnerStatus';
import { EmptyMachineComposer } from './EmptyMachineWorkspace';
import { MachineSetupCard } from './MachineSetupCard';
import { MachineEngines } from './RunnerEngines';
import { RunnerRegisterGuide } from './RunnerRegisterGuide';
import { RunnerSignIn } from './RunnerSignIn';
import { RunnerUpdateIndicator } from './RunnerUpdateIndicator';
import { RunNeverStartedCard, runNeverStarted, type NeverStartedInput } from './RunNeverStartedCard';
import { EngineKeysFooter } from './EngineKeysFooter';
import { MachineSettingsPage } from './settings/MachineSettingsPage';
import { WorkspaceMachinesPanel } from './settings/WorkspaceMachinesPanel';
import { accountNameOf, defaultAccountName } from '../lib/engineAccounts';
import { REPO_CLEANUP_QUEUED, repoCleanupConfirm } from '../lib/repoCleanup';
import type { Runner } from './TasksSidePanel';

/** The runner, engine, usage and machine surfaces in the interface's language. */

const zh = createTranslator('zh-Hans', messages).t;
let container: HTMLDivElement;
let root: Root;
let client: QueryClient;

beforeAll(() => {
  // Bare stubs: Base UI's menus and popovers ask for these in jsdom.
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
  window.matchMedia ??= ((query: string) => ({
    matches: false, media: query, onchange: null, addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  })) as typeof window.matchMedia;
});

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } })));
  localStorage.setItem(UI_LANGUAGE_STORAGE_KEY, 'zh-Hans');
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
});

/** Mounts it in Chinese, and waits for the catalog's own chunk to have drawn `words`. */
async function mountZh(element: ReactElement, words: string, path = '/') {
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[path]}><LocaleProvider>{element}</LocaleProvider></MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await vi.waitFor(async () => {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    expect(document.body.innerHTML).toContain(words);
  });
}

/** Every text and spoken label on the page that still reads as an English phrase: two lowercase-led words in a row. */
function englishLeft(names: readonly string[] = []): string[] {
  const said: string[] = [];
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) {
    if (!walk.currentNode.parentElement?.closest('code, style, script')) said.push(walk.currentNode.textContent ?? '');
  }
  for (const element of document.body.querySelectorAll('[aria-label], [title], [placeholder]')) {
    for (const name of ['aria-label', 'title', 'placeholder']) said.push(element.getAttribute(name) ?? '');
  }
  return said.filter((text) => {
    const rest = names.reduce((left, name) => left.replaceAll(name, ''), text);
    return /[A-Za-z’']{2,} [a-z’']{2,}/.test(rest);
  });
}

const runner = (over: Record<string, unknown> = {}): Runner =>
  ({
    id: 'runner1', name: 'hpc-box', online: true, status: 'ONLINE', activeSessions: 0, maxConcurrent: 16,
    reposRoot: '/home/orbit/orbit-repos', lastHeartbeatAt: new Date().toISOString(),
    capabilities: ['dir-probe/v1', 'create-workdir/v1', 'create-workdir/v2'],
    engines: [
      { engine: 'claude', installed: true, auth: 'yes', version: '2.1.0 (Claude Code)' },
      { engine: 'codex', installed: true, auth: 'no', version: '0.146.0' },
      { engine: 'kimi', installed: false, auth: 'unknown' },
      { engine: 'dsh', installed: false, auth: 'unknown' },
    ],
    planUsage: {
      provider: 'claude', fetchedAt: new Date().toISOString(),
      windows: { fiveHour: { utilization: 40, resetsAt: '2027-01-01T00:00:00Z' }, sevenDay: { utilization: 12, resetsAt: '2027-01-03T00:00:00Z' } },
    },
    ...over,
  }) as unknown as Runner;

describe('the runner surfaces in Chinese', () => {
  it('draws a machine’s engines: their state, usage and actions', async () => {
    await mountZh(
      <MachineEngines runner={runner()} signIn={null} onSignIn={() => {}} openAccounts={[]} onFoldAccounts={() => {}} />,
      zh('settings.runnerEngineSignedOut'),
    );
    const install = [...container.querySelectorAll('[data-engine="kimi"] button')].map((b) => b.textContent);
    expect(install).toContain(zh('sessions.transcriptInstall'));
    expect(englishLeft()).toEqual([]);
  });

  it('draws DeepSeek Harness’s row, and what a runner too old for it says', async () => {
    await mountZh(<DshRunnerStatus runner={runner({ capabilities: [] })} />, zh('sessions.transcriptDshRunnerPredates'));
    expect(container.textContent).toContain(zh('settings.runnerResourcesUpdate'));
    expect(englishLeft()).toEqual([]);
  });

  it('draws a sign-in before it starts, under way and failed', async () => {
    const login = (over: Partial<RunnerLoginState>): RunnerLoginState =>
      ({ status: null, engine: null, url: null, userCode: null, message: null, ...over });
    client.setQueryData(['runner-login', 'r1'], login({}));
    client.setQueryData(['runner-login', 'r2'], login({
      status: 'awaiting_approval', engine: 'codex', url: 'https://auth.openai.com/codex/device', userCode: 'ZXHO-K06HC',
    }));
    client.setDefaultOptions({ queries: { retry: false, staleTime: Infinity } });
    await mountZh(
      <>
        <RunnerSignIn runnerId="r1" engine="claude" />
        <RunnerSignIn runnerId="r2" engine="codex" />
        <RunnerSignIn runnerId="r1" engine="kimi" />
      </>,
      zh('settings.accountCopyEnterCode'),
    );
    expect(container.textContent).toContain('ZXHO-K06HC');
    expect(englishLeft()).toEqual([]);
  });

  it('draws the update pill and its popover', async () => {
    const updating = runner({
      capabilities: [SELF_UPDATE_NOW_V1],
      selfUpdate: { state: 'enabled', phase: 'waitingForIdle', targetVersion: '0.1.257', turnsInFlight: 1 },
      drainWaiting: { sessions: 10, messages: 19 },
      updateTurns: [{ id: 'turn1', title: '任务', startedAt: new Date(Date.now() - 300_000).toISOString() }],
    });
    await mountZh(<RunnerUpdateIndicator runner={updating} machine="HPC" />, 'runner-update-pill');
    await vi.waitFor(() => expect(englishLeft()).toEqual([]));
    await act(async () => container.querySelector<HTMLElement>('.runner-update-pill')!.click());
    expect(document.querySelector('.runner-update-popover-body')?.textContent).toMatch(/\p{Script=Han}/u);
    expect(englishLeft()).toEqual([]);
  });

  it('draws Add a machine and the workspace card', async () => {
    await mountZh(<RunnerRegisterGuide inSettings />, zh('projects.machineAddLead'));
    // The prompt is what the reader hands an agent, so it stays English.
    const prompts = [...container.querySelectorAll('.runner-prompt-text')].map((p) => p.textContent!);
    expect(prompts.length).toBeGreaterThan(0);
    expect(englishLeft(prompts)).toEqual([]);
  });

  it('draws the setup card', async () => {
    await mountZh(
      <MachineSetupCard runner={runner() as never} onCreate={() => {}} creating={false} createError={null} welcome />,
      zh('projects.machineSetupChooseStart'),
    );
    const kinds = [...container.querySelectorAll('.msc-choices button')].map((b) => [b.textContent, b.getAttribute('aria-pressed')]);
    expect(kinds).toEqual([[zh('projects.machineSetupExistingFolder'), 'false'], [zh('sessions.folderDialogNew'), 'true']]);
    expect(englishLeft()).toEqual([]);
  });

  it('draws the history a folder holds, and an account’s pause', async () => {
    const until = new Date(Date.now() + 3 * 3_600_000).toISOString();
    await mountZh(
      <>
        <ClaudeHistoryOffer
          history={{ conversations: 2, windowDays: 30, bytes: 70_000, events: 12, transcripts: [{ title: '', messages: 3, lastActiveAt: until }] } as never}
          value="none"
          onChange={() => {}}
        />
        <AccountPauseStatus until={until} now={Date.now()} status={{ label: zh('settings.poolStatusAvailable'), color: 'green' }} />
        <AccountPauseActions name="work" endpoint="/x" />
      </>,
      zh('projects.machineHistoryTitle'),
    );
    // Available says nothing beside a pause, in any language.
    expect(container.querySelector('.account-pause-remaining')?.textContent).not.toContain(zh('settings.poolStatusAvailable'));
    await act(async () => container.querySelector<HTMLElement>('.account-pause-actions button')!.click());
    expect(document.body.textContent).toContain(zh('projects.runnerPauseNote'));
    expect(englishLeft()).toEqual([]);
  });

  it('draws the composer of a workspace with no machine', async () => {
    await mountZh(<EmptyMachineComposer workspaceId="w" />, zh('sessions.consoleMachinesNone'));
    expect(englishLeft()).toEqual([]);
  });

  it('draws the reset credit, its status and its confirmation', async () => {
    const now = new Date();
    const card = codexResetCard(resetRunner(now, { rateLimitReset: resetBlock(now) } as never), now, false, undefined, undefined, zh);
    const state = {
      card, operation: null, operationLagging: false, create: { phase: 'retrying' }, notice: null, hiddenBy: null, now,
      runnerOnline: true, accountChanged: false, busy: false, confirmOpen: true,
      openConfirm: () => {}, cancelConfirm: () => {}, confirm: () => {}, retry: () => {}, dismiss: () => {},
      returnFocus: { current: null }, statusRef: { current: null }, useButtonRef: { current: null },
    } as unknown as CodexResetCreditState;
    await mountZh(
      <>
        <CodexResetCreditCard state={state} />
        <CodexResetConfirm state={state} usagePercent={92} accountLabel="a@example.com" />
      </>,
      zh('projects.codexResetRetrying'),
    );
    expect(document.body.textContent).toContain(zh('projects.codexResetConfirmBody'));
    expect(document.body.textContent).toContain(zh('projects.codexResetUsageChange', { percent: '92' }));
    expect(englishLeft()).toEqual([]);
  });

  it('draws the card of a run that never started, and its causes', async () => {
    const input = (error: string, over: Partial<NeverStartedInput> = {}): NeverStartedInput => ({
      session: { id: 's', status: 'FAILED', numTurns: 0, engineStartedAt: null, error } as never, runtime: 'claude', runnerName: 'hpc-box', ...over,
    });
    const offline = runNeverStarted(input('runner offline'), zh, 'zh-Hans')!;
    expect(offline.why).toBe(zh('projects.runnerNeverOffline'));
    expect(offline.body).toBe(zh('projects.runnerNeverOfflineBody', { machine: 'hpc-box' }));
    expect(runNeverStarted(input(''), zh)!.why).toBe(zh('projects.runnerNeverDied'));
    expect(runNeverStarted(input('Claude Code is not signed in'), zh)!.why).toBe(zh('projects.runnerNeverNeedsAuth', { engine: 'Claude Code' }));
    // The server's own sentence is read in English and shown as it was written.
    expect(runNeverStarted(input('Claude Code is not signed in'), zh)!.body).toBe('Claude Code is not signed in');
    await mountZh(<RunNeverStartedCard never={offline} actions={{ sendAgain: () => {}, openRunner: () => {} }} />, zh('projects.runnerNeverTitle'));
    expect(container.textContent).toContain(zh('projects.runnerNeverSendAgain'));
    expect(englishLeft()).toEqual([]);
  });
});

/** Answers each GET the way the server would: `answers` by the path's start, every other one empty. */
function serve(answers: Record<string, unknown>) {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const path = String(input).replace(/^.*\/api/, '');
    const key = Object.keys(answers).find((start) => path.startsWith(start));
    return new Response(JSON.stringify(key ? answers[key] : []), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }));
}

describe('the machine settings in Chinese', () => {
  it('draws a machine’s own page', async () => {
    serve({ '/runners': [runner()] });
    await mountZh(
      <Routes><Route path="/settings/machines/:id" element={<MachineSettingsPage />} /></Routes>,
      zh('projects.machineDelete'),
      '/settings/machines/runner1',
    );
    expect(englishLeft()).toEqual([]);
  });

  it('draws the machines a workspace runs on, and Add a machine', async () => {
    const runners = [runner(), runner({ id: 'runner2', name: 'old-mac', online: false, capabilities: ['os:darwin'] })];
    await mountZh(
      <WorkspaceMachinesPanel id="w" name="orbit" machines={[]} runners={runners} editable openAdd />,
      zh('projects.machinePanelAdd'),
    );
    expect(englishLeft()).toEqual([]);
  });

  it('draws the keys footer under a machine’s engines', async () => {
    serve({ '/providers': [{ id: 'p1', slug: 'deepseek', presetSlug: 'deepseek', name: 'DeepSeek', enabled: true, engines: ['claude'] }] });
    await mountZh(<EngineKeysFooter runner={runner()} />, zh('projects.runnerKeysCount', { count: 1 }));
    expect(englishLeft()).toEqual([]);
  });

  it('names the accounts the reader has not named', () => {
    expect(accountNameOf({ id: 'default' }, zh)).toBe(zh('projects.runnerAccountDefault'));
    expect(accountNameOf({ id: 'default' })).toBe('Default');
    expect(accountNameOf({ id: '2' }, zh)).toBe(zh('projects.runnerAccountNumbered', { id: '2' }));
    expect(defaultAccountName([{ id: 'default' }], zh)).toBe(zh('projects.runnerAccountNumbered', { id: '2' }));
  });

  it('draws the card of a session its paused account holds, and each way out', async () => {
    const until = '2099-01-01T00:00:00.000Z';
    await mountZh(
      <AccountPausedCard account="Work" others={[{ id: 'a2', label: 'Personal' }]} onSwitch={() => {}}
        resume={{ name: 'Work', until, endpoint: '/runners/r/accounts/claude/a1/pause' }} />,
      accountPausedText('Work', zh),
    );
    for (const words of [zh('sessions.displayAccountPaused'), zh('sessions.composerSwitchTo', { account: 'Personal' }), zh('projects.runnerAccountResume')]) {
      expect(container.textContent).toContain(words);
    }
    expect(englishLeft()).toEqual([]);
    await mountZh(<AccountPausedCard account={null} others={[]} resume={null} onOpenSettings={() => {}} />, accountPausedText(null, zh));
    expect(container.textContent).toContain(zh('projects.runnerAccountSettings'));
    expect(englishLeft()).toEqual([]);
  });

  it('asks before repairing a stuck checkout, and says it is queued', () => {
    expect(repoCleanupConfirm('/srv/app', zh)).toEqual({
      title: zh('projects.machineCleanupTitle'),
      content: zh('projects.machineCleanupBody', { root: '/srv/app' }),
      okText: zh('projects.machineCleanupConfirm'),
    });
    expect(repoCleanupConfirm('/srv/app')).toEqual({
      title: 'Clean up this checkout?',
      content:
        'Orbit will save everything /srv/app currently holds — uncommitted edits, conflict markers,' +
        ' untracked files — to a new orbit/rescue-… branch, then return the checkout to its last' +
        ' commit so merges work again. Nothing is discarded, and the rescue branch is never deleted.',
      okText: 'Save and clean up',
    });
    expect(zh(REPO_CLEANUP_QUEUED)).not.toContain('checkout');
  });
});
