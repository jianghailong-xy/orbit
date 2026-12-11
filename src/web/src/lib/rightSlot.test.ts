// @vitest-environment jsdom
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { rightSlot, useRightSlot, type SlotEntry } from './rightSlot';

function snapshot() {
  let state!: ReturnType<typeof useRightSlot>;
  function Probe() { state = useRightSlot(); return null; }
  renderToString(createElement(Probe));
  return state;
}
const entry = (id: SlotEntry['id']) => ({ id, onEvict: vi.fn() });
afterEach(() => rightSlot.closeAll());

it.each(['project', 'settings', 'html', 'task', 'chat'] as const)('Help borrows the %s host and returns it on Back', id => {
  const base = { ...entry(id), host: document.createElement('div') };
  const help = entry('help');
  rightSlot.open(base, 'replace');
  rightSlot.open(help, 'push');
  rightSlot.open(help, 'push');
  expect(snapshot().top?.host).toBe(base.host);
  expect(snapshot().below).toBe(base);
  rightSlot.back();
  expect(help.onEvict).toHaveBeenCalledTimes(1);
  expect(base.onEvict).not.toHaveBeenCalled();
  expect(snapshot().top?.id).toBe(id);
  expect(snapshot().below).toBeUndefined();
});

it('replaces the whole stack and evicts from top to bottom', () => {
  const project = entry('project'), task = entry('task'), chat = entry('chat');
  rightSlot.open(project, 'replace');
  rightSlot.open(task, 'push');
  rightSlot.open(chat, 'replace');
  expect(task.onEvict).toHaveBeenCalledBefore(project.onEvict);
  expect(snapshot().below).toBeUndefined();
  expect(snapshot().top).toBe(chat);
});

it('closes every level exactly once and tolerates Back on an empty stack', () => {
  const entries = [entry('project'), entry('html'), entry('help')];
  for (const item of entries) rightSlot.open(item, 'push');
  rightSlot.closeAll();
  rightSlot.back();
  for (const item of entries) expect(item.onEvict).toHaveBeenCalledTimes(1);
  expect(snapshot().top).toBeUndefined();
});
