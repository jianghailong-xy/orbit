// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BriefInput } from '@orbit/shared';
import { BriefBody } from './ProjectsBrief';

/**
 * The Brief's three states (contract §13.7, board docs/mocks/projects-brief/board.png revision 3,
 * lower half), each drawn from a case of the shared parity fixture the macOS, iOS and Android
 * Briefs read too. The words are asserted as literals, not read back from the fixture's `expect`,
 * so a change to the copy has to be made here on purpose.
 */
const FIXTURE = JSON.parse(
  readFileSync(resolve(__dirname, '../../../shared/src/projects-brief.fixture.json'), 'utf8'),
) as { cases: { case: string; input: BriefInput }[] };

function input(name: string): BriefInput {
  const found = FIXTURE.cases.find((each) => each.case === name);
  if (!found) throw new Error(`no fixture case "${name}"`);
  // The fixture's ids are words ("m-ios"); the web's links encode real UUIDs, and no id is drawn.
  return {
    ...found.input,
    projects: found.input.projects.map((project, i) => ({
      ...project,
      id: `0195c0de-0000-7000-8000-${String(i).padStart(12, '0')}`,
    })),
  };
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;
const onRetry = vi.fn();
const onOpenCoordinator = vi.fn();

async function render(nameOrInput: string | BriefInput, options: { phone?: boolean } = {}): Promise<void> {
  if (!container) {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  }
  const mountedRoot = root!;
  const resolved = typeof nameOrInput === 'string' ? input(nameOrInput) : nameOrInput;
  await act(async () => {
    mountedRoot.render(
      <MemoryRouter>
        <BriefBody
          input={resolved}
          phone={options.phone ?? false}
          onRetry={onRetry}
          restPath={(half) => `/projects?tab=all&rest=${half}`}
          onOpenCoordinator={onOpenCoordinator}
        />
      </MemoryRouter>,
    );
  });
}

const page = () => container!.querySelector<HTMLElement>('.projects-brief')!;
const headline = () => page().querySelector('.projects-brief-headline > span:first-child')?.textContent;
const subline = () => page().querySelector('.projects-brief-subline')?.textContent ?? null;
const closing = () =>
  [...page().querySelectorAll('.projects-brief-closing > span')].map((span) => span.textContent);
const banner = () => page().querySelector('.projects-brief-banner');
const chips = () => [...page().querySelectorAll<HTMLButtonElement>('.projects-brief-chip')];
const rows = (group?: string) =>
  [...page().querySelectorAll<HTMLElement>(
    group ? `section[aria-label="${group}"] .projects-brief-row` : '.projects-brief-row',
  )];
const rest = () =>
  [...page().querySelectorAll<HTMLAnchorElement>('.projects-brief-rest a')].map((link) => link.textContent);
const groupHeads = () =>
  [...page().querySelectorAll('.projects-brief-group-head')].map((head) => head.textContent);

function button(name: string): HTMLButtonElement {
  const found = [...page().querySelectorAll<HTMLButtonElement>('button')].find(
    (each) => each.textContent?.trim() === name,
  );
  if (!found) throw new Error(`no button "${name}"`);
  return found;
}

async function press(el: HTMLElement): Promise<void> {
  await act(async () => {
    el.click();
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  onRetry.mockReset();
  onOpenCoordinator.mockReset();
});

afterEach(async () => {
  const mountedRoot = root;
  root = null;
  if (mountedRoot) await act(async () => mountedRoot.unmount());
  container?.remove();
  container = null;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
});

describe('zero items', () => {
  it('says nothing needs you, the rest line and that no project is asking', async () => {
    await render('zero: nothing needs you, 5 projects moved today');

    expect(headline()).toBe('Nothing needs you.');
    expect(subline()).toBe(' 5 projects moved today.');
    expect(rest()).toEqual(['5 moved today ›', '14 quiet for a day or more ›']);
    expect(closing()).toEqual(['No project is asking for you.', 'Checked 40s ago']);
    // No groups, no chips, no warning, no filler.
    expect(groupHeads()).toEqual([]);
    expect(chips()).toEqual([]);
    expect(banner()).toBeNull();
    expect(page().classList.contains('projects-brief-stale')).toBe(false);
    expect(page().textContent).toBe(
      'Nothing needs you. 5 projects moved today.'
        + '5 moved today ›14 quiet for a day or more ›'
        + 'No project is asking for you.Checked 40s ago',
    );
  });

  it('with no other project at all, is the headline and the closing line alone', async () => {
    await render('zero: nothing open at all');

    expect(headline()).toBe('Nothing needs you.');
    expect(subline()).toBeNull();
    expect(page().querySelector('.projects-brief-rest')).toBeNull();
    expect(closing()).toEqual(['No project is asking for you.', 'Checked 5m ago']);
  });
});

describe('many items', () => {
  const MANY = 'many: 43 things across 9 projects';

  it('draws the kind chips, the first 5 rows of a long group and Show all', async () => {
    await render(MANY);

    expect(headline()).toBe('43 things need you, across 9 projects.');
    expect(subline()).toBe(' 2 other projects moved today.');
    expect(chips().map((chip) => chip.textContent)).toEqual([
      'All 43',
      'Blockers 31',
      'Questions 6',
      'Start 3',
      'Merge 1',
      'Escalated 2',
    ]);
    expect(chips().map((chip) => chip.getAttribute('aria-pressed'))).toEqual([
      'true', 'false', 'false', 'false', 'false', 'false',
    ]);
    expect(groupHeads()).toEqual([
      'Work already under way40first 5 shown',
      'Not started yet3Start requests · longest wait first',
    ]);
    expect(rows('Work already under way')).toHaveLength(5);
    expect(rows('Not started yet')).toHaveLength(3);
    expect(rows()[0]?.textContent).toBe(
      'BLOCKERAllow background refresh on cellular data?iOS client performance · Critical · 116d · '
        + '+14 more blockers on this projectReply to coordinatorOpen blocker ›',
    );
    expect(button('Show all 40 ›')).toBeTruthy();
    expect(closing()).toEqual(['No other project is asking for you.', 'Checked 40s ago']);
  });

  it('Show all opens every item of the group, one row each', async () => {
    await render(MANY);

    await press(button('Show all 40 ›'));
    expect(rows('Work already under way')).toHaveLength(40);
    expect(page().textContent).not.toContain('Show all');
    expect(page().textContent).not.toContain('more blockers on this project');
    expect(groupHeads()).toEqual([
      'Work already under way40blockers, questions, merges and other items on running projects · longest wait first',
      'Not started yet3Start requests · longest wait first',
    ]);
    // The other group is untouched.
    expect(rows('Not started yet')).toHaveLength(3);
  });

  it('on phone, shows first 5 shown while cut and hides normal group notes', async () => {
    await render(MANY, { phone: true });

    expect(groupHeads()).toEqual([
      'Work already under way40first 5 shown',
      'Not started yet3',
    ]);
    expect(rows('Work already under way')).toHaveLength(5);

    await press(button('Show all 40 ›'));
    expect(rows('Work already under way')).toHaveLength(40);
    expect(groupHeads()).toEqual([
      'Work already under way40',
      'Not started yet3',
    ]);
  });

  it('a chip narrows the groups to its kind; the headline and closing still speak for all', async () => {
    await render(MANY);

    await press(button('Questions 6'));
    expect(button('Questions 6').getAttribute('aria-pressed')).toBe('true');
    expect(button('All 43').getAttribute('aria-pressed')).toBe('false');
    expect(groupHeads()).toEqual([
      'Work already under way6blockers, questions, merges and other items on running projects · longest wait first',
    ]);
    expect(rows().every((row) => row.dataset.kind === 'COORDINATOR_QUESTION')).toBe(true);
    expect(headline()).toBe('43 things need you, across 9 projects.');
    expect(closing()).toEqual(['No other project is asking for you.', 'Checked 40s ago']);

    await press(button('Blockers 31'));
    expect(groupHeads()).toEqual(['Work already under way31blockers, questions, merges and other items on running projects · longest wait first']);
    expect(rows().every((row) => row.dataset.kind === 'BLOCKER')).toBe(true);

    await press(button('Start 3'));
    expect(groupHeads()).toEqual(['Not started yet3Start requests · longest wait first']);
    expect(rows()).toHaveLength(3);

    await press(button('All 43'));
    expect(groupHeads()).toEqual([
      'Work already under way40first 5 shown',
      'Not started yet3Start requests · longest wait first',
    ]);
  });

  it('switching chips resets Show all and +N more expansions', async () => {
    await render(MANY);

    await press(button('Show all 40 ›'));
    expect(rows('Work already under way')).toHaveLength(40);

    await press(button('Blockers 31'));
    expect(rows('Work already under way')).toHaveLength(3);

    await press(button('All 43'));
    expect(rows('Work already under way')).toHaveLength(5);
    expect(button('Show all 40 ›')).toBeTruthy();

    await press(button('+14 more blockers on this project'));
    expect(rows('Work already under way')).toHaveLength(19);

    await press(button('Blockers 31'));
    await press(button('All 43'));
    expect(rows('Work already under way')).toHaveLength(5);
    expect(button('+14 more blockers on this project')).toBeTruthy();
  });

  it('shows all applicable rows when a refresh removes chips or the selected kind', async () => {
    await render(MANY);
    await press(button('Questions 6'));
    expect(rows()).toHaveLength(2);

    // Refresh many -> normal: chips disappear and all normal rows are shown.
    await render('normal: the board, 19 things across 6 projects');
    expect(chips()).toEqual([]);
    expect(rows()).toHaveLength(6);

    // Refresh back to many, select Start 3, then remove all START_REQUEST items (chips remain, Start vanishes).
    await render(MANY);
    await press(button('Start 3'));
    expect(rows()).toHaveLength(3);

    const base = input(MANY);
    const withoutStarts: BriefInput = {
      ...base,
      projects: base.projects.map((project) => ({
        ...project,
        items: project.items.filter((item) => item.kind !== 'START_REQUEST'),
      })),
    };
    await render(withoutStarts);
    expect(button('All 40').getAttribute('aria-pressed')).toBe('true');
    expect(rows('Work already under way')).toHaveLength(5);
    expect(rows('Not started yet')).toHaveLength(0);
  });

  it('on phone, exposes both Reply to coordinator and Start a coordinator on the three eligible kinds beside the compact primary button', async () => {
    await render(MANY, { phone: true });
    await press(button('Show all 40 ›'));

    const eligible = new Set(['BLOCKER', 'ESCALATED', 'START_REQUEST']);
    const secondaryLabels = new Set<string>();
    for (const row of rows()) {
      const kind = row.dataset.kind ?? '';
      const primary = row.querySelector<HTMLElement>('.projects-brief-button');
      const secondary = row.querySelector<HTMLButtonElement>('.projects-brief-secondary');
      expect(primary).not.toBeNull();
      expect(primary?.getAttribute('aria-label')).toBeTruthy();
      if (eligible.has(kind)) {
        expect(secondary).not.toBeNull();
        const label = secondary!.textContent?.trim() ?? '';
        expect(['Reply to coordinator', 'Start a coordinator']).toContain(label);
        expect(secondary!.getAttribute('aria-label')).toMatch(new RegExp(`^${label}, .+`));
        secondaryLabels.add(label);
      } else {
        expect(secondary).toBeNull();
      }
    }
    expect(secondaryLabels).toEqual(new Set(['Reply to coordinator', 'Start a coordinator']));

    const replyBtn = rows().find(
      (row) => row.querySelector('.projects-brief-secondary')?.textContent === 'Reply to coordinator',
    )?.querySelector<HTMLButtonElement>('.projects-brief-secondary');
    const startBtn = rows().find(
      (row) => row.querySelector('.projects-brief-secondary')?.textContent === 'Start a coordinator',
    )?.querySelector<HTMLButtonElement>('.projects-brief-secondary');
    await press(replyBtn!);
    await press(startBtn!);
    expect(onOpenCoordinator).toHaveBeenCalledTimes(2);
    expect(onOpenCoordinator).toHaveBeenNthCalledWith(1, expect.any(String), null);
    expect(onOpenCoordinator).toHaveBeenNthCalledWith(2, expect.any(String), null);
  });
});

describe('refresh failed', () => {
  it('keeps the last rows dimmed under the warning bar, in the past tense', async () => {
    await render('failed: what was true at 18:10');

    expect(banner()?.textContent).toBe("⚠ Couldn't refresh. Showing what was true at 18:10.Retry");
    expect(page().classList.contains('projects-brief-stale')).toBe(true);
    expect(headline()).toBe('19 things needed you, across 6 projects.');
    // The subline and the rest line are as out of date as everything else, so neither is drawn.
    expect(subline()).toBeNull();
    expect(page().querySelector('.projects-brief-rest')).toBeNull();
    expect(rows()).toHaveLength(6);
    expect(closing()).toEqual(["Can't say whether anything else is asking for you.", 'Last checked 18:10']);

    await press(button('Retry'));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('with nothing last time, says nothing needed you and still cannot vouch for the rest', async () => {
    await render('failed: nothing needed you');

    expect(banner()?.textContent).toBe("⚠ Couldn't refresh. Showing what was true at 18:10.Retry");
    expect(headline()).toBe('Nothing needed you.');
    expect(subline()).toBeNull();
    expect(rows()).toEqual([]);
    expect(closing()).toEqual(["Can't say whether anything else is asking for you.", 'Last checked 18:10']);
  });
});
