// @vitest-environment jsdom
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import {
  COORDINATOR_DELIVERY_KINDS,
  createTranslator,
  MANAGED_RUNNER_CONTRACT_VERSION,
  MANAGED_RUNNER_COPY,
  managedRunnerDisplay,
  t as en,
  type CoordinatorDeliveryCard,
  type LinkPreview,
  type ManagedRunnerStatus,
  type PlanUsageSnapshot,
} from '@orbit/shared';
import { messages } from '@orbit/shared/i18n/zh-Hans';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { coordinatorDeliverySentence } from '../lib/coordinatorDelivery';
import { LocaleProvider, UI_LANGUAGE_STORAGE_KEY } from '../lib/locale';
import { settingPathLabel, settingPlace, settingPlaceTitle } from '../lib/settingsChange';
import { BackgroundShellsTray } from './BackgroundShellsTray';
import { BackgroundWakeCard } from './BackgroundWakeCard';
import { CoordinatorDeliveryLine, deliverySentence } from './CoordinatorDeliveryLine';
import { DecisionStrip, exceptionPointer, settlementPointer } from './DecisionRail';
import { ManagedRunnerNotice, nextTryLine } from './ManagedRunnerNotice';
import { OrbitLinkCard, orbitLinkProgressLine, orbitLinkRuns, orbitLinkStalled } from './OrbitLinkCard';
import { PlanUsageIndicator } from './PlanUsageIndicator';
import { openSessionFind, SessionFind } from './SessionFind';
import { SettingsLinkCard } from './SettingsLinkCard';
import { ToolCallBody, toolCallHeading } from './ToolCallBody';

/** The session's chrome (the pinned line, the trays, the link cards, find, plan usage) in the interface's language. */

const zh = createTranslator('zh-Hans', messages).t;
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.setItem(UI_LANGUAGE_STORAGE_KEY, 'zh-Hans');
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  localStorage.clear();
});

/** Mounts it in Chinese, and waits for the catalog's own chunk to have drawn `words`. */
async function mountZh(element: ReactElement, words: string) {
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter><LocaleProvider>{element}</LocaleProvider></MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await vi.waitFor(async () => {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    expect(document.body.innerHTML).toContain(words);
  });
}

const NOW = Date.now();
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

describe('the session’s chrome in Chinese', () => {
  it('draws a tool call’s body', async () => {
    await mountZh(
      <ToolCallBody toolName="Bash" input={{ command: 'make', timeout: 600_000, dangerouslyDisableSandbox: true }} />,
      zh('sessions.approvalToolSandboxOff'),
    );
    expect(container.textContent).toContain(zh('sessions.approvalToolTimeout', { duration: zh('sessions.approvalToolMinutes', { count: '10' }) }));
    expect(container.textContent).toContain(zh('sessions.ownerRequestStepCopy'));
    expect(toolCallHeading('Edit', {})).toBe('Edit a file?');
    expect(toolCallHeading('Edit', {}, zh)).toBe(zh('sessions.approvalToolEditFile'));
  });

  it('draws the background tray', async () => {
    const shell = (id: string, status: 'running' | 'done') => ({
      shellId: id, toolUseId: id, command: `run ${id}`, startedSeq: 1, startedTs: ago(5), status, kind: 'shell',
      latestOutput: null, endedAt: status === 'done' ? ago(1) : null,
    });
    const shells = [shell('a', 'running'), shell('b', 'done')] as never;
    await mountZh(<BackgroundShellsTray events={[]} live serverShells={shells} />, zh('sessions.transcriptToolBackground'));
    const running = zh('sessions.displayCountRunning', { count: '1' });
    expect(container.querySelector('.bg-tray-count')?.textContent).toBe(running);
    const toggle = container.querySelector<HTMLButtonElement>('.wt-expand')!;
    expect(toggle.getAttribute('aria-label')).toBe(zh('sessions.transcriptBackgroundSpoken', { summary: running }));
    await act(async () => toggle.click());
    expect(container.textContent).toContain(zh('sessions.transcriptBackgroundTitle'));
    expect(container.querySelector('.bg-shell-age')?.textContent).toBe('5 分钟前');
    await act(async () => container.querySelector<HTMLElement>('.bg-shell-head')!.click());
    expect(container.textContent).toContain(zh('sessions.transcriptBackgroundNoOutput'));
  });

  it('draws the pinned line', async () => {
    await mountZh(
      <DecisionStrip
        queue={{ decidingSessionId: 's', count: 0, oldestAgeSeconds: null, pending: [] }}
        questions={[{ itemId: 'q', question: 'Which branch?', ageSeconds: 3700 }]}
        confirmation="START"
        open={false}
        onToggle={() => {}}
      />,
      zh('sessions.lineCoordinatorQuestion'),
    );
    const line = container.querySelector('.decision-strip-line')!;
    expect(line.getAttribute('aria-label')).toBe(zh('sessions.lineSaid', {
      sender: zh('sessions.lineWaitingCount', { count: '1' }),
      text: `${zh('sessions.lineCoordinatorQuestion')} · Which branch?`,
    }));
    expect(line.textContent).toContain('1 小时 1 分钟');
    expect(line.textContent).toContain(zh('sessions.transcriptGoToCard'));
    expect(settlementPointer('CRITERIA_CHANGE', zh)).toBe(zh('sessions.approvalCriteriaConfirmNew'));
    expect(exceptionPointer({ title: 'T', assigneeReason: 'ESCALATED' as never }, 'Fix it', zh)).toBe(`${zh('sessions.lineEscalated')} · Fix it`);
  });

  it('draws the find bar', async () => {
    await mountZh(
      <SessionFind sessionId="s" containerRef={{ current: null }} loadOlder={async () => false} hasOlder={() => false} oldestSeq={() => null} />,
      '',
    );
    await act(async () => openSessionFind());
    expect(container.querySelector('input')?.placeholder).toBe(zh('sessions.transcriptFindPlaceholder'));
    expect([...container.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual([
      `${zh('sessions.transcriptFindPrevious')} (⇧↵)`, `${zh('sessions.transcriptFindNext')} (↵)`, `${zh('common.close')} (Esc)`,
    ]);
  });

  it('draws a settings link by the setting’s own name and place', async () => {
    const place = settingPlace('theme') ?? settingPlace('uiLanguage')!;
    await mountZh(<SettingsLinkCard place={place} />, zh('sessions.approvalSettingsOpen'));
    expect(container.querySelector('.settings-link-card-title')?.textContent).toBe(settingPlaceTitle(place, zh));
    expect(container.querySelector('.settings-link-card-path')?.textContent).toBe(settingPathLabel(place, zh));
  });

  it('draws plan usage', async () => {
    const usage = {
      provider: 'claude',
      sevenDay: { utilization: 95, resetsAt: new Date(NOW + 60 * 3_600_000).toISOString() },
      extraUsage: { enabled: true, usedMinor: 1234, limitMinor: 5000, exponent: 2, currency: 'USD' },
      resetGrants: { eligible: true, resetsLeft: 2 },
    } as unknown as PlanUsageSnapshot;
    await mountZh(<PlanUsageIndicator usage={usage} />, zh('sessions.composerPlanUsageReading', { reading: '95%' }));
    await act(async () => container.querySelector('button')!.click());
    await vi.waitFor(() => expect(document.querySelector('.cu-pop')).not.toBeNull());
    const pop = document.querySelector('.cu-pop')!.textContent;
    for (const words of [
      zh('sessions.composerWindowWeeklyAll'), zh('sessions.planUsageExtra'),
      zh('settings.sandboxesDiskOf', { used: '$12.34', total: '$50.00' }), zh('sessions.planUsageResetsLeft', { count: 2 }),
    ]) expect(pop).toContain(words);
    expect(pop).not.toMatch(/Resets|Weekly|Extra|Open/);
  });

  it('draws the managed runner’s state, and the server’s own reason as sent', async () => {
    const status = (over: Partial<ManagedRunnerStatus>) => ({
      enabled: true, contractVersion: MANAGED_RUNNER_CONTRACT_VERSION, managementState: 'FAILED', desiredState: 'RUNNING',
      actions: { canRetry: true, canEnsure: false, canWake: false }, reason: null, ...over,
    }) as unknown as ManagedRunnerStatus;
    const managed = (s: ManagedRunnerStatus) => ({ status: s, display: managedRunnerDisplay(s)! }) as never;
    await mountZh(<ManagedRunnerNotice managed={managed(status({}))} />, zh('sessions.consoleManagedFailedTitle'));
    expect(container.textContent).toContain(zh('sessions.consoleManagedFailedDetail'));
    expect(container.querySelector('button')?.textContent).toBe(zh('common.retry'));
    await mountZh(
      <ManagedRunnerNotice managed={managed(status({ reason: { code: 'X', message: 'The disk is gone.', retryable: false } as never }))} />,
      'The disk is gone.',
    );
    expect(nextTryLine({ attempt: 6, at: null })).toBe('Attempt 6 · next automatic try as soon as work is waiting');
    expect(nextTryLine({ attempt: 6, at: null }, zh, 'zh-Hans')).toBe(zh('sessions.managedNoticeAttemptDue', { attempt: '6' }));
  });

  it('draws a task’s link card, and leaves out a run’s word that repeats its status', async () => {
    const preview = {
      kind: 'task', id: 't', state: 'ok',
      task: {
        title: 'Ship it', status: 'DONE', running: false, queued: false, project: null, assignee: null, runs: 1204,
        lastRun: { status: 'SUCCEEDED', runState: 'SUCCEEDED', numTurns: 93, endedAt: ago(5) }, updatedAt: ago(5),
      },
    } as unknown as LinkPreview;
    const link = { target: { kind: 'task', id: '01a0d6a9-d763-70e1-b4cf-8793e971b511' }, source: { kind: 'ref', ref: 'x' } } as never;
    await mountZh(
      <OrbitLinkCard link={link} preview={preview} host="h" stateWord={() => zh('sessions.displayFinished')} />,
      zh('sessions.orbitLinkUnassigned'),
    );
    expect(container.querySelector('.olc-word')?.textContent).toBe(zh('common.statusDone'));
    expect(container.querySelector('.olc-meta')?.textContent).toBe([
      zh('sessions.orbitLinkUnassigned'), '1,204 次运行', '93 个轮次', '5 分钟前',
    ].join(' · '));
  });

  it('dates a wake in Chinese and leaves the agent’s words alone', async () => {
    const wake = { wakeups: [{ dueAt: ago(5), reason: 'check CI', delaySeconds: null, prompt: '' }], text: 'raw' } as never;
    await mountZh(<BackgroundWakeCard wake={wake} ts={ago(5)} />, '5 分钟前');
    expect(container.textContent).toContain('check CI');
  });
});

describe('a delivery line’s sentence', () => {
  const card = (kind: CoordinatorDeliveryCard['kind'], count: number): CoordinatorDeliveryCard => ({
    kind, task: { id: 't', title: 'Use {count} and $&' }, revision: 3, count, deliveredAt: '2026-10-31T11:30:00.000Z', toCoordinator: false,
  });

  it('is lib/coordinatorDelivery’s in English, for every kind, and another in Chinese', () => {
    for (const kind of COORDINATOR_DELIVERY_KINDS) for (const count of [1, 9]) {
      expect(deliverySentence(card(kind, count), en), kind).toBe(coordinatorDeliverySentence(card(kind, count)));
      expect(deliverySentence(card(kind, count), zh), kind).not.toBe(coordinatorDeliverySentence(card(kind, count)));
    }
  });

  it('is drawn in Chinese with where it was sent', async () => {
    await mountZh(<CoordinatorDeliveryLine card={card('DEPENDENT_READY', 1)} text="told" />, zh('sessions.deliveryLineSessionTold'));
    expect(container.querySelector('.coordinator-delivery-sentence')?.textContent).toBe(zh('sessions.deliveryLineDependentReady', { task: 'Use {count} and $&' }));
    expect(container.querySelector('.coordinator-delivery-sent')?.textContent).toContain('已发送给此会话');
  });
});

describe('English words are what they were', () => {
  it('counts a link card’s runs, stalled tasks and progress', () => {
    expect(orbitLinkRuns(0)).toBe('never run');
    expect(orbitLinkRuns(1204)).toBe('1,204 runs');
    expect(orbitLinkStalled(1)).toBe('1 task is ready, but nothing is running.');
    expect(orbitLinkStalled(1204)).toBe('1,204 tasks are ready, but nothing is running.');
    expect(orbitLinkProgressLine({ done: 7, total: 8, open: 1, failed: 1 })).toBe('Done 7 / 8 · Open 1 · Failed 1');
  });

  it('takes a managed runner’s words from the catalog as the shared display writes them', () => {
    expect(en('sessions.consoleManagedFailedDetail')).toBe(MANAGED_RUNNER_COPY.detail.failed);
    expect(en('sessions.managedNoticeRegisterOwn')).toBe(MANAGED_RUNNER_COPY.registerOwn);
  });
});
