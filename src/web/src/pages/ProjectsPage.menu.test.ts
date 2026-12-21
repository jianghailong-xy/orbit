import { describe, expect, it, vi } from 'vitest';
import type { MenuItem } from '../components/ui/Menu';
import { projectMenuItems } from './ProjectsPage';

/**
 * The project's own actions in the header's ⋯ menu: each is listed only while the server would
 * accept it, so a drawn entry is never one the server refuses.
 */
const labels = (items: MenuItem[]) =>
  items.map((item) => ('label' in item && typeof item.label === 'string' ? item.label : item.type ?? item.key));

const on = () => ({ start: vi.fn(), press: vi.fn(), recordDone: vi.fn(), remove: vi.fn() });
const project = (over: Partial<Parameters<typeof projectMenuItems>[0]> = {}) => ({
  status: 'OPEN' as const,
  title: 'Session move',
  derivedDone: null,
  _count: { tasks: 9 },
  ...over,
});

describe('the project page’s ⋯ actions', () => {
  it('offers the owner’s own start before the project has started, with no plan required', () => {
    expect(labels(projectMenuItems(project({ _count: { tasks: 0 } }), false, on()))).toEqual([
      'Start project…',
      'Record as done…',
      'Record as cancelled…',
      'separator',
      'Delete project…',
    ]);
  });

  it('lists Delete only while nothing is filed under the project: the server refuses it otherwise', () => {
    expect(labels(projectMenuItems(project(), true, on()))).toEqual(['Record as done…', 'Record as cancelled…']);
  });

  it('offers only Reopen once a status is recorded', () => {
    expect(labels(projectMenuItems(project({ status: 'DONE' }), true, on()))).toEqual(['Reopen project…']);
    expect(labels(projectMenuItems(project({ status: 'CANCELLED' }), true, on()))).toEqual(['Reopen project…']);
  });

  it('records done through the done check’s dialog where the server has one, else the plain question', () => {
    const handlers = on();
    const gated = projectMenuItems(project({ derivedDone: { counts: {} } as never }), true, handlers);
    const done = gated.find((item) => item.key === 'done') as { onSelect: () => void };
    done.onSelect();
    expect(handlers.recordDone).toHaveBeenCalledTimes(1);
    expect(handlers.press).not.toHaveBeenCalled();

    const plain = projectMenuItems(project(), true, handlers).find((item) => item.key === 'done') as { onSelect: () => void };
    plain.onSelect();
    expect(handlers.press).toHaveBeenCalledWith('DONE');
  });
});
