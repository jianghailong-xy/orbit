// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useSideFit } from '../../lib/panelLayout';
import { usePanelWidth } from '../../lib/usePanelWidth';
import { SidePanel } from './SidePanel';

const row = document.createElement('div');
let root: ReturnType<typeof createRoot>;
let measure: () => void;
const close = vi.fn();
function Column() {
  const panel = usePanelWidth({ key: 'panel-test', initial: 300, min: 200, max: 500, edge: 'left' });
  const mode = useSideFit(row, { width: panel.width, keepMain: 400, dockAt: 961 });
  return <SidePanel mode={mode} width={panel.width} resize={panel} onClose={close} label="Details">Content</SidePanel>;
}
function setRow(width: number) {
  Object.defineProperty(row, 'clientWidth', { configurable: true, value: width });
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { measure = callback; }
    observe() {}
    disconnect() {}
  });
  vi.stubGlobal('innerWidth', 961);
  setRow(700);
  root = createRoot(row);
  act(() => root.render(<Column />));
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
  localStorage.clear();
  close.mockClear();
});
it('docks at exact fit and mounts the keyboard resizer beside the surface', () => {
  const handle = row.querySelector('[role="separator"]')!;
  expect(handle.nextElementSibling?.matches('aside.panel[aria-label="Details"]')).toBe(true);
  act(() => handle.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowRight' })));
  expect(row.querySelector('aside')?.style.width).toBe('292px');
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  expect(close).not.toHaveBeenCalled();
});
it('floats when the observed row shrinks or the viewport falls below dockAt', () => {
  act(() => { setRow(699); measure(); });
  expect(row.querySelector('.panel--float')?.textContent).toBe('Content');
  expect(row.querySelector('[role="separator"]')).toBeNull();
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  expect(close).toHaveBeenCalledOnce();
  act(() => { setRow(700); measure(); });
  expect(row.querySelector('.panel')).toBeTruthy();
  act(() => { vi.stubGlobal('innerWidth', 960); window.dispatchEvent(new Event('resize')); });
  expect(row.querySelector('.panel--float')).toBeTruthy();
});
