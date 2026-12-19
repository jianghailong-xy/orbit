// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { rightSlot } from '../lib/rightSlot';
import { SessionRightColumn, type SessionRightColumnProps } from './SessionRightColumn';

vi.mock('./HtmlFileView', () => ({ HtmlFilePanel: () => <div className="html-panel" /> }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function props(): SessionRightColumnProps {
  const handleProps = {};
  return {
    setDetailHost: () => {},
    html: {
      file: { key: 'attachment:1', name: 'runloop.go', path: null, url: 'blob:x' } as never,
      crowds: false, expanded: false, onExpandedChange: () => {}, width: 480, resizing: false, handleProps, onClose: () => {},
    },
    settings: { props: null, width: 400, resizing: false, handleProps, crowds: false },
    project: {
      open: true, projectId: 'p1', onDemand: false, onClose: () => {}, width: 480, resizing: false, handleProps,
      canHostTask: true, setSlotHost: () => {}, label: 'Project', renderHead: () => null, renderItems: () => null, loading: false,
    },
  };
}

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  act(() => rightSlot.closeAll());
  document.body.innerHTML = '';
});

/**
 * A file opened over a task docked in the project column draws in that column. The column drops its padding
 * only for the docked task (which brings its own); the preview's head keeps the column's gutter.
 */
describe('SessionRightColumn', () => {
  function render() {
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(<SessionRightColumn {...props()} />));
    return host.querySelector('.session-project-column')!;
  }

  it('keeps the column padding while a file previews over a docked task', () => {
    act(() => {
      rightSlot.open({ id: 'task', backLabel: 'Some task', onEvict: () => {} }, 'push');
      rightSlot.open({ id: 'html', backLabel: 'Some task', onEvict: () => {} }, 'push');
    });
    const column = render();
    expect(column.querySelector('.html-panel')).not.toBeNull();
    expect(column.classList.contains('is-task-host')).toBe(false);
  });

  it('drops it for the docked task itself', () => {
    act(() => rightSlot.open({ id: 'task', onEvict: () => {} }, 'push'));
    const column = render();
    expect(column.querySelector('.session-project-task-host')).not.toBeNull();
    expect(column.classList.contains('is-task-host')).toBe(true);
  });
});
