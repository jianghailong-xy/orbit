// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { usePanelWidth } from '../../lib/usePanelWidth';
import { useWikiDirectoryWidth } from '../../lib/wikiDirectoryWidth';
import { PanelResizer } from './PanelResizer';

function Panel({ storageKey, edge }: { storageKey: string; edge: 'left' | 'right' }) {
  const panel = usePanelWidth({ key: storageKey, initial: 300, min: 200, max: 500, keepBeside: () => 420, edge });
  return <PanelResizer aria-label="Resize panel" data-resizing={panel.resizing} {...panel.handleProps} />;
}

const container = document.createElement('div');
let root: ReturnType<typeof createRoot>;
function render(storageKey: string, edge: 'left' | 'right') {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(container);
  act(() => root.render(<Panel storageKey={storageKey} edge={edge} />));
  return container.querySelector<HTMLElement>('[role=separator]')!;
}

afterEach(() => {
  act(() => root.unmount());
  localStorage.clear();
  vi.unstubAllGlobals();
});

it('captures the drag, clamps against adjacent content, and saves on release under the original dot key', () => {
  const key = 'orbit.sessionColWidth';
  localStorage.setItem(key, '340');
  const handle = render(key, 'right');
  handle.setPointerCapture = vi.fn();
  handle.releasePointerCapture = vi.fn();
  const pointer = (type: string, x: number) => act(() => {
    handle.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 7, isPrimary: true, clientX: x }));
  });
  expect(handle.tabIndex).toBe(0);
  expect(handle.getAttribute('aria-orientation')).toBe('vertical');
  expect(handle.getAttribute('aria-valuemin')).toBe('200');
  expect(handle.getAttribute('aria-valuemax')).toBe('420');
  pointer('pointerdown', 50);
  expect(handle.setPointerCapture).toHaveBeenCalledWith(7);
  expect(handle.dataset.resizing).toBe('true');
  pointer('pointermove', 300);
  expect(handle.getAttribute('aria-valuenow')).toBe('420');
  expect(localStorage.getItem(key)).toBe('340');
  pointer('pointerup', 100);
  expect(handle.releasePointerCapture).toHaveBeenCalledWith(7);
  expect(handle.dataset.resizing).toBe('false');
  expect(localStorage.getItem(key)).toBe('390');
});

it('clamps a legacy colon key on read and saves both keyboard steps in the direction of the left edge', () => {
  const key = 'orbit:wiki-directory-width';
  localStorage.setItem(key, '800');
  const handle = render(key, 'left');
  expect(handle.getAttribute('aria-valuenow')).toBe('420');
  const arrow = (key: string, shiftKey = false) => act(() => {
    handle.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true }));
  });
  arrow('ArrowRight', true);
  expect(localStorage.getItem(key)).toBe('380');
  arrow('ArrowLeft');
  expect(localStorage.getItem(key)).toBe('388');
});

it.each([
  [null, 300], ['junk', 300], ['150', 200], ['312.4', 312],
])('reads the stored width %s without rewriting it', (stored, expected) => {
  const key = 'orbit:drive-folders-width';
  if (stored !== null) localStorage.setItem(key, String(stored));
  const handle = render(key, 'right');
  expect(handle.getAttribute('aria-valuenow')).toBe(String(expected));
  expect(localStorage.getItem(key)).toBe(stored);
});

it('adjusts the Wiki grid track without adding the directory overhang to each keyboard step', () => {
  function Directory() {
    const panel = useWikiDirectoryWidth();
    return <div style={{ marginLeft: -32 }}><PanelResizer {...panel.handleProps} /></div>;
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(container);
  act(() => root.render(<Directory />));
  const column = container.firstElementChild!;
  vi.spyOn(column, 'getBoundingClientRect').mockReturnValue({ width: 280 } as DOMRect);
  act(() => column.firstElementChild!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
  expect(localStorage.getItem('orbit:wiki-directory-width')).toBe('256');
});
