// @vitest-environment jsdom
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { SETTING_ROWS, createTranslator, type TieredSettingKey } from '@orbit/shared';
import { messages } from '@orbit/shared/i18n/zh-Hans';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApprovalInfo } from '../api';
import { buildBatchGraph, describeShape } from '../lib/batchGraph';
import { LocaleProvider, UI_LANGUAGE_STORAGE_KEY } from '../lib/locale';
import { keyPathLabel, settingTitle, settingValueLabel, settingsChangeCopy } from '../lib/settingsChange';
import { localizedAgo } from '../lib/cardAgo';
import { ApprovalPanel, batchShape, toolHeading } from './ApprovalPanel';
import { toolCallHeading } from './ToolCallBody';

const zh = createTranslator('zh-Hans', messages).t;
let container: HTMLDivElement | null = null;
let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  localStorage.clear();
});

async function mountZh(element: ReactElement) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.setItem(UI_LANGUAGE_STORAGE_KEY, 'zh-Hans');
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter><LocaleProvider>{element}</LocaleProvider></MemoryRouter>
      </QueryClientProvider>,
    );
  });
  // The zh-Hans catalog is its own chunk: wait for it rather than for a number of ticks.
  await act(async () => { await import('@orbit/shared/i18n/zh-Hans'); });
  await vi.waitFor(async () => {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    expect(container!.querySelector('.approval-actions')!.textContent).toContain(zh('sessions.approvalChatEmoji'));
  });
  return container.textContent ?? '';
}

const card = (toolName: string, input: unknown): ApprovalInfo =>
  ({ id: 'a1', sessionId: 's1', toolName, input, status: 'PENDING', createdAt: '' }) as unknown as ApprovalInfo;

describe('approval cards in Chinese', () => {
  it('draws a task create from the zh-Hans catalog', async () => {
    const text = await mountZh(<ApprovalPanel onDecide={() => {}} approval={card('orbit_task_create', {
      title: 'Ship it', description: 'x', acceptanceCriteria: 'It ships', acceptsStartAfterCreate: true,
      preview: { needsManualStart: 1, lists: [{ id: 'l', title: 'Release' }] },
    })} />);
    for (const words of [
      zh('sessions.approvalCreateTaskConfirm'), zh('sessions.approvalCreateIt'), zh('sessions.approvalCreateAndStart'),
      zh('sessions.approvalCreateDoneWhen'), zh('sessions.approvalImpactManual', { count: 1 }),
      zh('sessions.approvalBatchInto', { lists: 'Release' }), zh('sessions.approvalCreateFoldDescription', { chars: '1' }),
    ]) expect(text).toContain(words);
    expect(text).not.toMatch(/Confirm|Create|Done when/);
  });

  it('draws a workspace write from the zh-Hans catalog', async () => {
    const text = await mountZh(<ApprovalPanel onDecide={() => {}} approval={card('orbit_agent_update', {
      name: 'web', runner: { name: 'mac' }, changes: { systemPrompt: '', env: {}, enableWorktree: true }, envRemoved: ['A'],
    })} />);
    for (const words of [
      zh('sessions.approvalWorkspaceChangeConfirm', { name: 'web' }), zh('sessions.approvalOnRunner', { runner: 'mac' }),
      zh('sessions.approvalWorkspaceBaseInstructions'), zh('sessions.approvalWorkspaceCleared'),
      zh('sessions.approvalWorkspaceWorktreeOn'), zh('sessions.approvalWorkspaceNoVariables'),
      zh('sessions.approvalWorkspaceVariablesRemoved'), zh('sessions.approvalWorkspaceNote'), zh('sessions.approvalSaveChanges'),
    ]) expect(text).toContain(words);
  });
});

describe('words the card localizes from a module that draws English', () => {
  const task = (ref: string, ...on: string[]) => ({ title: ref, ref, dependsOnRefs: on });
  it.each([
    [[task('a')]],
    [[task('a'), task('b')]],
    [[task('a'), task('b', 'a')]],
    [[task('a'), task('b', 'a'), task('c', 'a')]],
    [[task('a'), task('b'), task('c', 'a', 'b')]],
    [[]],
  ])('describes a batch as describeShape does', (tasks) => {
    const graph = buildBatchGraph(tasks);
    expect(batchShape(graph)).toBe(describeShape(graph));
    expect(batchShape(graph, zh)).not.toMatch(/task|chain|parallel/);
  });

  it.each(['Bash', 'Edit', 'MultiEdit', 'Write', 'Read', 'NotebookEdit', 'WebFetch', 'WebSearch', 'Grep', 'Glob', 'mcp__x'])(
    'asks about %s in the UI language', (tool) => {
      expect(toolHeading(tool, {})).toBe(toolCallHeading(tool, {}));
      expect(toolHeading(tool, {}, zh)).not.toBe(toolCallHeading(tool, {}));
    });

  it('says how long ago in the UI language', () => {
    for (const text of ['just now', '12s ago', '3m ago', '3h 20m ago', '9h ago', '2d 4h ago', '8d ago']) {
      expect(localizedAgo(text)).toBe(text);
      expect(localizedAgo(text, zh)).not.toMatch(/ago|now/);
    }
    expect(localizedAgo('unknown', zh)).toBe('unknown');
  });
});

describe('a SETTINGS_CHANGE card in the UI language', () => {
  it('titles every key as Settings does in English, and in Chinese otherwise', () => {
    for (const key of Object.keys(SETTING_ROWS) as TieredSettingKey[]) {
      expect(settingTitle(key), key).toBe(SETTING_ROWS[key].title);
      expect(settingTitle(key, zh), key).not.toBe(SETTING_ROWS[key].title);
    }
  });

  it('reads values, places and buttons from the zh-Hans catalog', () => {
    expect(keyPathLabel('translationEnabled', zh)).toBe(
      [zh('settings.title'), zh('settings.pageGeneral'), zh('settings.sectionTranslation')].join(' › '));
    expect(settingValueLabel('recaps', true, zh)).toBe(zh('common.on'));
    expect(settingValueLabel('defaultPermissionMode', 'bypassPermissions', zh)).toBe(zh('settings.feishuGroupModeBypass'));
    expect(settingValueLabel('translationLanguage', 'ja', zh)).toBe(zh('common.languageJa'));
    expect(settingsChangeCopy(zh).heading(2)).toBe(zh('sessions.approvalSettingsHeading', { count: 2 }));
  });
});
