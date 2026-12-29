import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';

export interface SlotEntry {
  id: 'help' | 'chat' | 'project' | 'task' | 'landing' | 'html' | 'settings' | 'guide' | 'app';
  backLabel?: string;
  onEvict: () => void;
  host?: HTMLElement;
}

let stack: SlotEntry[] = [];
/** What "‹" (or Esc) just led back from, until another panel opens or closes. */
let returnedFrom: SlotEntry['id'] | undefined;
const listeners = new Set<() => void>();
function publish(next: SlotEntry[], evicted: SlotEntry[] = [], from?: SlotEntry['id']) {
  stack = next;
  for (const entry of evicted.reverse()) entry.onEvict();
  returnedFrom = from;
  for (const listener of listeners) listener();
}

function open(entry: SlotEntry, how: 'replace' | 'push') {
  const others = stack.filter(item => item.id !== entry.id);
  if (how === 'replace') publish([entry], others);
  else publish([...others, entry]);
}

function back() {
  if (stack.length) publish(stack.slice(0, -1), stack.slice(-1), stack.at(-1)!.id);
}

function closeAll() {
  publish([], stack.slice());
}

// An explicit request for an occupant that is still stacked returns to its existing entry.
function resume(id: SlotEntry['id']) {
  const index = stack.findIndex(entry => entry.id === id);
  if (index >= 0 && index < stack.length - 1) publish(stack.slice(0, index + 1), stack.slice(index + 1));
  return index >= 0;
}

/** The owner already closed or unmounted. Release its place without closing it again. */
function release(id: SlotEntry['id']) {
  if (stack.some(entry => entry.id === id)) publish(stack.filter(entry => entry.id !== id));
}

function read() { return stack; }
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export const rightSlot = { open, back, closeAll, release, resume };

export function useRightSlot() {
  const entries = useSyncExternalStore(subscribe, read, read);
  const top = entries.at(-1);
  const host = entries.find(entry => entry.host)?.host;
  return { top: top && host ? { ...top, host } : top, below: entries.at(-2), returnedFrom, open, back, closeAll };
}

/** Reflect a page's URL/device state on mount and release its entry on navigation. */
export function useSlotOccupant(id: SlotEntry['id'], active: boolean, onEvict: () => void, backLabel?: string, host?: HTMLElement) {
  const latest = useRef(onEvict);
  latest.current = onEvict;
  useLayoutEffect(() => {
    if (!active) return;
    const entry = { id, onEvict: () => latest.current(), backLabel, host };
    if (id === 'project' || (id === 'chat' && (stack.at(-1)?.id === 'help' || stack.at(-1)?.id === 'guide'))) {
      // The underlying page can finish loading after a deep link, the Help shortcut or a link in the guide's answer.
      publish([entry, ...stack.filter(item => item.id !== id)]);
    } else if (stack[0]?.id === 'project') {
      publish([stack[0], entry], stack.slice(1));
    } else {
      open(entry, 'replace');
    }
    return () => release(id);
    // Metadata changes update the existing entry below without reopening it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, active]);
  useLayoutEffect(() => {
    const entry = stack.find(item => item.id === id);
    if (active && entry && (entry.host !== host || entry.backLabel !== backLabel)) {
      publish(stack.map(item => item === entry ? { ...item, host, backLabel } : item), [], returnedFrom);
    }
  }, [active, id, host, backLabel]);
}
