// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { rightSlot, useSlotOccupant } from '../lib/rightSlot';
import { SessionRightColumn, type SessionRightColumnProps } from './SessionRightColumn';

vi.mock('./HtmlFileView', () => ({ HtmlFilePanel: () => <div className="html-panel" /> }));
vi.mock('./SessionSettingsDrawer', () => ({ SessionSettingsDrawer: () => <aside className="session-col settings-panel" /> }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function props(mode: 'project' | 'html' | 'settings' = 'project'): SessionRightColumnProps {
  const handleProps = {};
  return {
    setDetailHost: () => {},
    html: {
      file: { key: 'attachment:1', name: 'runloop.go', path: null, url: 'blob:x' } as never,
      crowds: false, expanded: false, onExpandedChange: () => {}, width: 480, resizing: false, handleProps, onClose: () => {},
    },
    settings: { props: mode === 'settings' ? ({ onClose: () => {} } as never) : null, width: 400, resizing: false, handleProps, crowds: false },
    project: {
      open: mode === 'project', projectId: mode === 'project' ? 'p1' : null, onDemand: false, onClose: () => {}, width: 480, resizing: false, handleProps,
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

  it('marks the list as returning only when "‹" leads back to it from a landing or a task', () => {
    function Column() {
      const [slotHost, setSlotHost] = useState<HTMLDivElement | null>(null);
      useSlotOccupant('project', true, () => {}, 'Project', slotHost ?? undefined);
      const base = props();
      return <SessionRightColumn {...base} project={{ ...base.project, setSlotHost }} />;
    }
    const host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    act(() => root!.render(<Column />));
    const returning = () => host.querySelector('.session-project-column')!.classList.contains('is-back-to-list');
    const show = (id: 'landing' | 'task') => act(() => rightSlot.open({ id, onEvict: () => {} }, 'push'));
    expect(returning()).toBe(false);

    show('landing');
    expect(returning()).toBe(false);
    act(() => rightSlot.back());
    expect(returning()).toBe(true);

    // Leaving the conversation releases the landing; nobody pressed "‹".
    show('landing');
    act(() => rightSlot.release('landing'));
    expect(returning()).toBe(false);

    show('task');
    act(() => rightSlot.back());
    expect(returning()).toBe(true);

    show('task');
    act(() => rightSlot.release('task'));
    expect(returning()).toBe(false);
  });

  it('strips the outer panel frame when Assistant or Help center stacks over project, html or settings', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);

    for (const [under, selector] of [
      ['project', '.session-project-column'],
      ['html', '.session-html-column'],
      ['settings', '.session-col'],
    ] as const) {
      for (const over of ['guide', 'help'] as const) {
        act(() => {
          rightSlot.closeAll();
          rightSlot.open({ id: under, backLabel: under, onEvict: () => {} }, 'replace');
          root!.render(<SessionRightColumn {...props(under)} />);
        });
        const column = host.querySelector(selector)!;
        expect(column.classList.contains('is-task-host')).toBe(false);

        act(() => rightSlot.open({ id: over, onEvict: () => {} }, 'push'));
        expect(host.querySelector(selector)!.classList.contains('is-task-host')).toBe(true);
        expect(host.querySelector(selector)!.querySelector('.session-project-task-host')).not.toBeNull();

        act(() => rightSlot.back());
        expect(host.querySelector(selector)!.classList.contains('is-task-host')).toBe(false);
      }
    }
  });
});
