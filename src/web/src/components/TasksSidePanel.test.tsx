import { readFileSync } from 'node:fs';
import { fileURLToPath, URL } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  handleProjectsShortcut,
  handleNavActivation,
  ProjectRow,
  projectsShortcutLabel,
  WorkspaceRow,
  WorkspacesHead,
  WorkspaceStateMark,
  workspaceCountsPollInterval,
  workspaceRunnerIsOffline,
  workspaceShortcutLabel,
} from './TasksSidePanel';

// The app Tooltip draws its words only while open: this file reads them off the trigger, as `data-tip`.
vi.mock('./ui/Tooltip', async () => {
  const { cloneElement } = await import('react');
  return {
    CONTROL_TOOLTIP_DELAY_MS: 100,
    TEXT_TOOLTIP_DELAY_MS: 600,
    Tooltip: ({ children, content }: { children: import('react').ReactElement; content?: import('react').ReactNode }) =>
      cloneElement(children, (content ? { 'data-tip': content } : {}) as object),
  };
});

// TasksSidePanel itself reaches for localStorage, several polled queries and an SSE hook on
// mount, none of which exist in this Node test environment — so instead of mounting it, this
// asserts directly on the source for the two contract points TOP (not exported) drives: the
// fixed nav array both surfaces render from, and the `sel === t.key` highlight it feeds.
const source = readFileSync(fileURLToPath(new URL('./TasksSidePanel.tsx', import.meta.url)), 'utf8');
const styles = readFileSync(fileURLToPath(new URL('../index.css', import.meta.url)), 'utf8');

describe('TasksSidePanel nav', () => {
  // The Wiki's chat column narrower than 1440 asks for the icon rail (board docs/mocks/wiki-rail 03 C2): shown collapsed
  // while it asks, and the toggle opens it back for that while — neither writes the choice the owner keeps.
  it('shows the icon rail while a page asks for it, and keeps the owner’s own choice untouched', () => {
    expect(source).toContain('const folded = useSidebarFolded();');
    expect(source).toContain('const collapsed = kept || (folded && !unfolded);');
    const toggle = source.match(/const toggleCollapsed = useCallback\(\(\) => \{([\s\S]*?)\n {2}\}, \[folded, kept\]\);/)?.[1] ?? '';
    expect(toggle.indexOf('setUnfolded((u) => !u);\n      return;')).toBeGreaterThan(-1);
    expect(toggle.indexOf('setUnfolded')).toBeLessThan(toggle.indexOf('localStorage.setItem(SIDEBAR_COLLAPSED_KEY'));
  });

  it('adds Projects (icon, label, and shortcut) to the fixed TOP nav', () => {
    const topBlock =
      source.match(/const TOP(?:\s*:\s*TopNavItem\[\])?\s*=\s*\[([\s\S]*?)\n\];/)?.[1] ?? '';
    expect(topBlock).toMatch(
      /\{\s*key:\s*'projects',\s*icon:\s*<SidebarNavIcon name="projects"\s*\/>,\s*labelKey:\s*'common\.navProjects',\s*shortcut:\s*projectsShortcutLabel\(\)\s*,?\s*\}/,
    );
  });

  it('adds Tasks (icon and label, no shortcut) under Projects, as the iPhone drawer orders them', () => {
    const topBlock =
      source.match(/const TOP(?:\s*:\s*TopNavItem\[\])?\s*=\s*\[([\s\S]*?)\n\];/)?.[1] ?? '';
    expect(topBlock).toMatch(
      /\{\s*key:\s*'tasks',\s*icon:\s*<SidebarNavIcon name="tasks"\s*\/>,\s*labelKey:\s*'common\.navTasks'\s*,?\s*\}/,
    );
  });

  it('opens Projects with Cmd/Ctrl+P and takes the chord from browser Print', () => {
    const run = (overrides: Partial<Parameters<typeof handleProjectsShortcut>[0]> = {}) => {
      let opened = 0;
      let prevented = 0;
      const handled = handleProjectsShortcut(
        {
          altKey: false,
          ctrlKey: false,
          key: 'p',
          metaKey: true,
          preventDefault: () => {
            prevented += 1;
          },
          shiftKey: false,
          ...overrides,
        },
        () => {
          opened += 1;
        },
      );
      return { handled, opened, prevented };
    };

    expect(run()).toEqual({ handled: true, opened: 1, prevented: 1 });
    expect(run({ ctrlKey: true, key: 'P', metaKey: false })).toEqual({
      handled: true,
      opened: 1,
      prevented: 1,
    });
    expect(run({ metaKey: false })).toEqual({ handled: false, opened: 0, prevented: 0 });
    expect(run({ altKey: true })).toEqual({ handled: false, opened: 0, prevented: 0 });
    expect(run({ shiftKey: true })).toEqual({ handled: false, opened: 0, prevented: 0 });
    expect(run({ key: 'k' })).toEqual({ handled: false, opened: 0, prevented: 0 });
    expect(source).toContain("handleProjectsShortcut(event, () => openTopNav('projects'))");
  });

  it('shows the Projects shortcut in the expanded sidebar and collapsed-rail tooltip', () => {
    expect(projectsShortcutLabel(true)).toBe('⌘P');
    expect(projectsShortcutLabel(false)).toBe('Ctrl P');
    expect(source).toContain('className="tp-count tp-nav-shortcut"');
    expect(source).toContain("<Tooltip key={item.key} content={`${itemLabel}${item.shortcut ? `  ${item.shortcut}` : ''}`}");
    expect(styles).toMatch(
      /\.tp-workspace-shortcut,\s*\.tp-nav-shortcut\s*\{[\s\S]*?display:\s*none;/,
    );
    expect(styles).toMatch(
      /@media \(min-width:\s*961px\)[\s\S]*?\.app-shell \.app-nav:not\(\.collapsed\) \.tp-nav-shortcut\s*\{[\s\S]*?display:\s*inline;/,
    );
  });

  it('keeps the fixed destinations in TOP while leaving individual Workspaces out of a redundant parent', () => {
    const topBlock =
      source.match(/const TOP(?:\s*:\s*TopNavItem\[\])?\s*=\s*\[([\s\S]*?)\n\];/)?.[1] ?? '';
    const keys = [...topBlock.matchAll(/key:\s*'([^']+)'/g)].map((match) => match[1]);
    // The judgment inbox stood first here until migration 0229 removed the project acceptance
    // judgment: the page it opened read an endpoint that is no longer served. Following (the
    // watches page, docs/watch-contract.md) stood after Projects until it left the sidebar: its
    // watches are agents' waits, reached from the session that keeps them. Wiki went in under
    // Projects (design §12.1): a codebase has two faces, the work in it and what the work learned.
    // Tasks went in between when the rail's foot became the open projects: the task lists that
    // stood there are picked from the Tasks page's title, and this is the way to it. Runners and
    // Providers became the one Infrastructure (docs/mocks/infrastructure-page), which, renamed Machines &
    // models, moved to Settings and the account menu (docs/mocks/machines-and-models, 02). Waiting on
    // you left (docs/mocks/waiting-on-you-removal): a request lights the row of the session that filed it.
    // Scheduled keeps its own entry and count. Files, the account's drive, went in directly under the
    // Wiki (docs/mocks/drive/02-web, frame 1).
    expect(keys).toEqual(['projects', 'tasks', 'scheduled', 'wiki', 'drive']);
    // The rows' own group head (WorkspacesHead) names them the way Projects names its rows; it is
    // no destination, so it is no TOP entry either.
    expect(source).not.toContain('tp-workspaces-head');
  });

  it('renders TOP-derived items in both the collapsed rail and the expanded nav', () => {
    // Both surfaces map one list derived from TOP — `topItems`, which is TOP less the Wiki for an
    // account the server has not switched it on for, under Get started while a team has it — so a TOP
    // entry reaches both surfaces without either render site needing its own list. Nothing is appended
    // for admins: Admin is a row of the account menu (TasksSidePanel.admin.test.tsx).
    expect(source).toContain(
      "...TOP.filter((t) => (t.key !== 'wiki' || wikiShown(wikiSpaces)) && (t.key !== 'drive' || drive.enabled)),",
    );
    expect(source.match(/\{topItems\.map\(\(item\) => \{/g)).toHaveLength(2);
  });

  it('makes both fixed-nav surfaces keyboard-operable links with a current-page state', () => {
    let opened = 0;
    let prevented = 0;
    expect(handleNavActivation({
      key: 'Enter',
      preventDefault: () => { prevented += 1; },
    }, () => { opened += 1; })).toBe(true);
    expect({ opened, prevented }).toEqual({ opened: 1, prevented: 1 });
    expect(handleNavActivation({ key: ' ', preventDefault: () => { prevented += 1; } },
      () => { opened += 1; })).toBe(false);
    // The two surfaces. No group lists the wikis: the Wiki head's menu picks one.
    expect(source.match(/role="link"/g)).toHaveLength(2);
    expect(source.match(/tabIndex=\{0\}/g)).toHaveLength(2);
    expect(source.match(/role="button"\s+tabIndex=\{0\}/g)).toBeNull();
    expect(source.match(/aria-current=\{sel === item\.key \? 'page' : undefined\}/g)).toHaveLength(2);
  });

  it('highlights the matching TOP item by sel === item.key, on the rail too', () => {
    expect(source).toContain("`tp-rail-item ${sel === item.key ? 'active' : ''}`");
    expect(source).toContain("`tp-item ${sel === item.key ? 'active' : ''}`");
  });

  it('still falls back to pathname.slice(1) for sel — /projects resolves via this untouched branch', () => {
    // Guards against a sidebar-selection refactor: /projects matches none of the special-cased
    // prefixes (/workspaces/, /sessions/, /runner, /lists/), so it must keep landing here to
    // produce sel === 'projects' and light up the entry asserted above.
    expect(source).toContain(': loc.pathname.slice(1);');
  });

  it('leaves fixed navigation unselected for an unresolved workspace/session route', () => {
    expect(source).toMatch(
      /startsWith\('\/workspaces\/'\)[\s\S]*startsWith\('\/sessions\/'\)[\s\S]*\? ''/,
    );
  });

  it('maps a project detail URL to its row in the Projects group, or back to Projects', () => {
    // /projects/<id> would otherwise reach the slice(1) fallback above and produce
    // sel === 'projects/<id>', which matches nothing — the rail would go dark on the very page you
    // navigated to from it. The row lights when the group lists the project, and the entry when it
    // does not (TasksSidePanel.projects.test.tsx drives both).
    expect(source).toMatch(/startsWith\('\/projects\/'\)\s*\n?\s*\?\s*\(projectRowKey \?\? 'projects'\)/);
    // The runner branch is checked first and its /runner prefix must not swallow it.
    expect(source).not.toMatch(/startsWith\('\/project'\)/);
  });
});

const FIRST = '11111111-1111-4111-8111-111111111111';
const workspace = {
  id: FIRST,
  name: 'orbit',
  createdAt: '2026-08-26T00:00:00.000Z',
  runnerId: 'runner-1',
};

describe('TasksSidePanel workspace navigation', () => {
  it('keeps polling the aggregate quickly for running-only work that coarse SSE omits', () => {
    expect(workspaceCountsPollInterval([{ active: 0, running: 1 }])).toBe(5_000);
    expect(workspaceCountsPollInterval([{ active: 1, running: 0 }])).toBe(5_000);
    // A job in flight is live work the coarse stream cannot see either: at the slow cadence the
    // rail's mark would arrive after the job it is describing.
    expect(workspaceCountsPollInterval([{ active: 0, running: 0, jobs: 1 }])).toBe(5_000);
    expect(workspaceCountsPollInterval([{ active: 0, running: 0 }])).toBe(15_000);
    expect(source).not.toContain('controlLive ? false');
  });

  it('warns when Auto has no usable machine and treats a wakeable machine as available', () => {
    const w = { ...workspace, source: 'GITHUB', machines: [
      { runnerId: 'cloud', schedulingMode: 'AUTO', runner: { online: false } },
      { runnerId: 'gpu', schedulingMode: 'MANUAL', runner: { online: true } },
    ] };
    const badge = (wakeableRunnerId?: string) => renderToStaticMarkup(<WorkspaceRow workspace={w}
      wakeableRunnerId={wakeableRunnerId} runnerLabel="Cloud" active={false} offline={false} running={false}
      needsYou={0} onOpen={() => undefined} />);
    expect(badge()).toContain('No machine available for Auto routing');
    expect(badge('cloud')).not.toContain('No machine available for Auto routing');
    expect(badge('cloud')).not.toContain('orbit-badge');
  });

  it('lists several machines by name in a tooltip, not in the row', () => {
    const w = { ...workspace, source: 'GITHUB', machines: [
      { runnerId: 'r1', schedulingMode: 'AUTO', runner: { online: true } },
      { runnerId: 'r2', schedulingMode: 'AUTO', runner: { online: true } },
    ] };
    const html = renderToStaticMarkup(<WorkspaceRow workspace={w} runnerLabel="orbit-ws01"
      machineNames={['orbit-ws01', 'Mac mini']} active={false} offline={false} running={false}
      needsYou={0} onOpen={() => undefined} />);
    expect(html).toContain('data-tip="orbit-ws01\nMac mini"');
    expect(html).not.toContain('tp-workspace-runner');
    expect(html).not.toContain('2 machines');
    expect(html).toMatch(/^<div[^>]*class="tp-item[^"]*"[^>]*data-tip="orbit-ws01\nMac mini"/);
    expect(source).toContain('<Tooltip content={machinesTip} side="right">{row}</Tooltip>');
  });

  it('names a single healthy machine instead of counting it', () => {
    const row = (online: boolean) => renderToStaticMarkup(<WorkspaceRow workspace={{ ...workspace, source: 'GITHUB',
      machines: [{ runnerId: 'cloud', schedulingMode: 'AUTO', runner: { online } }] }}
      runnerLabel="Orbit Cloud" active={false} offline={false} running={false} needsYou={0} onOpen={() => undefined} />);
    expect(row(true)).not.toContain('1 machine');
    expect(row(true)).toContain('Orbit Cloud');
    // Its warning still needs the badge.
    expect(row(false)).toContain('1 machine');
    expect(row(false)).toContain('No machine available for Auto routing');
  });

  it('only calls a Runner offline after an explicit resolved false', () => {
    expect(workspaceRunnerIsOffline('runner-1', false)).toBe(true);
    expect(workspaceRunnerIsOffline('runner-1', true)).toBe(false);
    expect(workspaceRunnerIsOffline('runner-1', undefined)).toBe(false);
    expect(workspaceRunnerIsOffline(null, false)).toBe(false);
  });

  it('does not add a second divider when there are no Workspace rows', () => {
    expect(source).toContain('const hasWorkspaceRows = orderedWorkspaces.length > 0 || bareMachines.length > 0;');
    expect(source).toContain('{hasWorkspaceRows && hasProjects && <div className="tp-divider" />}');
  });

  it('labels exactly the first nine Workspace shortcuts for each desktop platform', () => {
    expect(workspaceShortcutLabel(0, true)).toBe('⌘1');
    expect(workspaceShortcutLabel(8, true)).toBe('⌘9');
    expect(workspaceShortcutLabel(0, false)).toBe('Ctrl 1');
    expect(workspaceShortcutLabel(8, false)).toBe('Ctrl 9');
    expect(workspaceShortcutLabel(9, true)).toBeNull();
    expect(workspaceShortcutLabel(-1, true)).toBeNull();
    expect(workspaceShortcutLabel(0.5, true)).toBeNull();
  });
});

describe('TasksSidePanel scrolling', () => {
  /** The declarations of the stylesheet's one top-level rule for exactly this selector. */
  const rule = (selector: string) =>
    styles.match(new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`))?.[1] ?? '';

  it('scrolls the groups as one under the fixed entries, each head held at the top', () => {
    // The middle itself no longer scrolls: the fixed entries stay put above the list.
    expect(rule('.tp-scroll')).not.toMatch(/overflow/);
    expect(rule('.tp-lists')).toMatch(/overflow-y:\s*auto;/);
    expect(rule('.tp-lists .tp-group-head')).toMatch(/position:\s*sticky;/);
    expect(styles).not.toMatch(/pin-workspaces/);
  });

  it('keeps one scrollbar gutter on every block, so ⌘P lines up with ⌘1', () => {
    for (const selector of ['.tp-scroll > .tp-section', '.tp-lists']) {
      expect(rule(selector)).toMatch(/scrollbar-gutter:\s*stable;/);
    }
  });
});

describe('TasksSidePanel workspace rows', () => {
  it('keeps workspace and runner metadata on one row', () => {
    const html = renderToStaticMarkup(
      <WorkspaceRow
        workspace={workspace}
        runnerLabel="wikova"
        active={false}
        offline={false}
        running={false}
        needsYou={0}
        onOpen={() => undefined}
      />,
    );
    expect(html).toContain('tp-workspace-label');
    expect(html).toContain('tp-workspace-name">orbit');
    expect(html).toContain('tp-workspace-runner');
    expect(html).toContain('wikova');
    expect(html).not.toContain('inset');
  });

  // Board docs/mocks/workspace-runner-label E1: with a pointer the machine shows on the hovered row only.
  it('shows the machine only on the hovered row, and on every row of a touch screen', () => {
    const block = styles.match(/@media \(hover: hover\) and \(min-width: 961px\) \{([\s\S]*?)\n\}/)?.[1] ?? '';
    expect(block).toContain(
      '.tp-item:not(:hover):not(.menu-open) .tp-workspace-separator,\n' +
        '  .app-shell .app-nav:not(.collapsed) .tp-item:not(:hover):not(.menu-open) .tp-workspace-runner {\n    display: none;',
    );
    expect(block).toMatch(/\.tp-workspace-runner \{\n {4}flex: none;\n {4}max-width: 60%;/);
  });

  // Board docs/mocks/workspace-machine-icon, B: Orbit Cloud's cloud, every other machine the folder.
  it('draws Orbit Cloud workspaces with its cloud and keeps the folder for your own machines', () => {
    const render = (cloud: boolean) =>
      renderToStaticMarkup(
        <WorkspaceRow
          workspace={workspace}
          runnerLabel={cloud ? 'Orbit Cloud' : 'hpc-01'}
          cloud={cloud}
          active={false}
          offline={false}
          running={false}
          needsYou={0}
          onOpen={() => undefined}
        />,
      );
    expect(render(true)).toContain('anticon-cloud');
    expect(render(true)).not.toContain('sidebar-nav-icon-files');
    expect(render(false)).toContain('sidebar-nav-icon-files');
    expect(render(false)).not.toContain('anticon-cloud');
    expect(source).toContain('cloud={onCloud}');
  });

  it('puts a folder in the shared first-level icon column and keeps the collapsed rail unchanged', () => {
    const html = renderToStaticMarkup(
      <WorkspaceRow
        workspace={workspace}
        runnerLabel="wikova"
        active
        offline={false}
        running={false}
        needsYou={0}
        onOpen={() => undefined}
      />,
    );
    expect(html).toContain('class="tp-item active"');
    expect(html).toContain('class="tp-ico tp-workspace-icon"');
    expect(html).toContain('sidebar-nav-icon-files');
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toContain('tp-workspace-icon-offline');
    expect(html).not.toContain('online');
    expect(html.indexOf('tp-workspace-icon')).toBeLessThan(html.indexOf('tp-workspace-label'));
    expect(styles).toMatch(/\.tp-ico\s*\{[\s\S]*?color:\s*var\(--text-2\)/);
    expect(styles).toMatch(/\.tp-item\.active \.tp-ico\s*\{[\s\S]*?color:\s*var\(--brand\)/);
    expect(styles).toMatch(/\.tp-workspace-icon-offline\s*\{[\s\S]*?position:\s*absolute/);
    expect(source).toContain('<span className="tp-rail-avatar">');
  });

  it('restores the visible desktop shortcut without displacing higher-priority attention', () => {
    const idle = renderToStaticMarkup(
      <WorkspaceRow
        workspace={workspace}
        runnerLabel="wikova"
        active={false}
        offline={false}
        running={false}
        needsYou={0}
        shortcutLabel="⌘1"
        onOpen={() => undefined}
      />,
    );
    const running = renderToStaticMarkup(
      <WorkspaceRow
        workspace={workspace}
        runnerLabel="wikova"
        active={false}
        offline={false}
        running
        needsYou={0}
        shortcutLabel="⌘1"
        onOpen={() => undefined}
      />,
    );
    const needsYou = renderToStaticMarkup(
      <WorkspaceRow
        workspace={workspace}
        runnerLabel="wikova"
        active={false}
        offline={false}
        running
        needsYou={2}
        shortcutLabel="⌘1"
        onOpen={() => undefined}
      />,
    );
    expect(idle).toContain('<kbd class="tp-count tp-workspace-shortcut"');
    expect(idle).toContain('>⌘1</kbd>');
    expect(running).toContain('>⌘1</kbd>');
    expect(running).toContain('tp-workspace-icon-running');
    expect(needsYou).not.toContain('tp-workspace-shortcut');
    expect(needsYou).toContain('tp-count needs-you');
    expect(styles).toMatch(/\.tp-workspace-shortcut\s*\{[\s\S]*?display:\s*none;/);
    expect(styles).toMatch(
      /@media \(min-width:\s*961px\)[\s\S]*?\.app-shell \.app-nav:not\(\.collapsed\) \.tp-workspace-shortcut\s*\{[\s\S]*?display:\s*inline;/,
    );
    expect(source).toContain('orderedWorkspaces.map((a, index) => {');
    // A held row previews the order it would leave behind; otherwise the label is the row's index.
    expect(source).toContain('shortcutLabel={workspaceShortcutLabel(dragPreviewIds?.indexOf(a.id) ?? index)}');
  });

  it('badges the folder in amber while Keep Free holds one of its sessions (board workspace-disk-low-mark, B)', () => {
    const row = (props: { diskHeld: boolean; running?: boolean; offline?: boolean }) =>
      renderToStaticMarkup(
        <WorkspaceRow
          workspace={workspace}
          runnerLabel="wikova"
          active={false}
          offline={props.offline ?? false}
          running={props.running ?? false}
          diskHeld={props.diskHeld}
          needsYou={0}
          onOpen={() => undefined}
        />,
      );
    expect(row({ diskHeld: true })).toContain('tp-workspace-icon-disk');
    expect(row({ diskHeld: true })).toContain('aria-label="Low disk space"');
    expect(row({ diskHeld: false })).not.toContain('tp-workspace-icon-disk');
    // It takes the corner from the running dot, and yields it to an offline runner's mark.
    expect(row({ diskHeld: true, running: true })).not.toContain('tp-workspace-icon-running');
    expect(row({ diskHeld: true, offline: true })).not.toContain('tp-workspace-icon-disk');
    expect(row({ diskHeld: true, offline: true })).toContain('tp-workspace-icon-offline');
    expect(styles).toMatch(/\.tp-workspace-icon-disk\s*\{[\s\S]*?color:\s*var\(--warning-solid\)/);
    // The collapsed rail marks it too, and the list reads the server's tally.
    expect(renderToStaticMarkup(<WorkspaceStateMark compact offline={false} running diskHeld needsYou={0} />)).toContain('tp-rail-disk');
    expect(source).toContain('diskHeld={workspaceDiskHeld.has(a.id)}');
  });

  it('puts a grey clock in the corner while a full runner holds its sessions and nothing runs (board queue-on-folder-and-workspace)', () => {
    const row = (props: { waiting: number; queued?: number; running?: boolean; offline?: boolean; diskHeld?: boolean }) =>
      renderToStaticMarkup(
        <WorkspaceRow
          workspace={workspace}
          runnerLabel="orbit-ws01"
          active={false}
          offline={props.offline ?? false}
          running={props.running ?? false}
          diskHeld={props.diskHeld ?? false}
          waiting={props.waiting}
          queued={props.queued ?? 0}
          needsYou={0}
          onOpen={() => undefined}
        />,
      );
    expect(row({ waiting: 2 })).toContain('tp-workspace-icon-waiting');
    expect(row({ waiting: 2 })).toContain('aria-label="2 sessions waiting for a free slot · orbit-ws01 is full"');
    expect(row({ waiting: 0 })).not.toContain('tp-workspace-icon-waiting');
    // Last in line: a running workspace is not stuck, and the disk badge and an offline runner say more.
    expect(row({ waiting: 2, running: true })).not.toContain('tp-workspace-icon-waiting');
    expect(row({ waiting: 2, running: true })).toContain('tp-workspace-icon-running');
    expect(row({ waiting: 2, diskHeld: true })).not.toContain('tp-workspace-icon-waiting');
    expect(row({ waiting: 2, offline: true })).not.toContain('tp-workspace-icon-waiting');
    expect(source).toContain('waiting={workspaceCapacityHeld.get(a.id) ?? 0}');
  });

  it('puts the same clock in the corner while a workspace has a queued turn with no capacity gate', () => {
    const row = (props: { waiting?: number; queued: number; running?: boolean; offline?: boolean; diskHeld?: boolean }) =>
      renderToStaticMarkup(
        <WorkspaceRow
          workspace={workspace}
          runnerLabel="orbit-ws01"
          active={false}
          offline={props.offline ?? false}
          running={props.running ?? false}
          diskHeld={props.diskHeld ?? false}
          waiting={props.waiting ?? 0}
          queued={props.queued}
          needsYou={0}
          onOpen={() => undefined}
        />,
      );
    expect(row({ queued: 2 })).toContain('tp-workspace-icon-waiting');
    expect(row({ queued: 2 })).toContain('aria-label="Queued"');
    expect(row({ queued: 0 })).not.toContain('tp-workspace-icon-waiting');
    // A full runner's free-slot wait keeps its own words when both are present; a running workspace keeps its dot.
    expect(row({ waiting: 1, queued: 2 })).toContain('aria-label="1 session waiting for a free slot · orbit-ws01 is full"');
    expect(row({ queued: 2, running: true })).not.toContain('tp-workspace-icon-waiting');
    expect(row({ queued: 2, diskHeld: true })).not.toContain('tp-workspace-icon-waiting');
    expect(row({ queued: 2, offline: true })).not.toContain('tp-workspace-icon-waiting');
    expect(source).toContain('queued={workspaceQueued.get(a.id) ?? 0}');
  });

  it('gives the drawer the folder dot rather than a trailing spinner of its own', () => {
    // The expanded list's trailing slot is the count's alone at every width, so the drawer's
    // running rows line up with its idle ones instead of pushing a spinner in front of a count.
    for (const running of [true, false]) {
      expect(
        renderToStaticMarkup(<WorkspaceStateMark offline={false} running={running} needsYou={0} />),
      ).toBe('');
    }
    // …and no width hides the folder's dots: they are not a desktop-only reveal any more.
    expect(styles).not.toMatch(/\.tp-workspace-icon-(?:running|jobs)\s*\{[^}]*display:\s*none/);
  });

  it('uses quiet Workspace dots at every width and in both sidebar densities', () => {
    const html = renderToStaticMarkup(
      <WorkspaceRow
        workspace={workspace}
        runnerLabel="wikova"
        active
        offline={false}
        running
        needsYou={0}
        onOpen={() => undefined}
      />,
    );
    expect(html).toContain('tp-workspace-icon-running');
    expect(html).toContain('data-tip="Running"');
    expect(html).toContain('aria-label="Workspace has a running session"');
    expect(html).not.toContain('anticon-loading');
    expect(styles).toMatch(
      /\.tp-workspace-icon-running\s*\{[\s\S]*?width:\s*6px;[\s\S]*?height:\s*6px;[\s\S]*?background:\s*var\(--brand\)/,
    );
    const dotRule = styles.match(/\.tp-workspace-icon-running\s*\{([\s\S]*?)\}/)?.[1] ?? '';
    expect(dotRule).not.toContain('animation');
    expect(styles).toMatch(
      /\.tp-item\.active \.tp-workspace-icon-running\s*\{[\s\S]*?box-shadow:\s*0 0 0 1\.5px var\(--bg-raised\)/,
    );
    const collapsedRailSpinnerSelector =
      '.app-shell .app-nav.collapsed .tp-rail-running';
    const collapsedRailSvgSelector = `${collapsedRailSpinnerSelector} > svg`;
    const collapsedRailDotSelector = `${collapsedRailSpinnerSelector}::after`;
    const desktopStart = styles.indexOf('@media (min-width: 961px)');
    const mobileStart = styles.indexOf('@media (max-width: 960px)', desktopStart);
    const desktopStyles = styles.slice(desktopStart, mobileStart);
    expect(desktopStart).toBeGreaterThanOrEqual(0);
    expect(mobileStart).toBeGreaterThan(desktopStart);
    expect(desktopStyles).not.toContain(':has(.workspace-split > .session-col)');
    expect(desktopStyles).toContain(collapsedRailSpinnerSelector);
    expect(desktopStyles).toContain(collapsedRailSvgSelector);
    expect(desktopStyles).toContain(collapsedRailDotSelector);
    expect(
      styles.match(new RegExp(`${collapsedRailSpinnerSelector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([\\s\\S]*?)\\}`))?.[1],
    ).toMatch(/background:\s*transparent;[\s\S]*animation:\s*none !important;/);
    expect(
      styles.match(new RegExp(`${collapsedRailSvgSelector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([\\s\\S]*?)\\}`))?.[1],
    ).toMatch(/visibility:\s*hidden;[\s\S]*animation:\s*none !important;/);
    const collapsedDotRule =
      styles.match(new RegExp(`${collapsedRailDotSelector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([\\s\\S]*?)\\}`))?.[1] ?? '';
    expect(collapsedDotRule).toMatch(
      /width:\s*6px;[\s\S]*height:\s*6px;[\s\S]*background:\s*var\(--brand\);[\s\S]*box-shadow:\s*0 0 0 1\.5px var\(--bg-raised\);/,
    );
    expect(collapsedDotRule).not.toContain('animation');
  });

  it('draws no breathing mark: a background job in flight lights the same still running dot', () => {
    // `running` already counts every session whose row spins, a background job's included (see `workspaceRunning`).
    expect(styles).not.toMatch(/tp-workspace-icon-jobs|tp-rail-jobs/);
    const desktopBlock = styles.slice(styles.indexOf('@media (min-width: 961px)'));
    expect(desktopBlock).not.toContain('status-glyph-breathe');
  });

  it('shows activity beside a needs-you count in every density, and keeps offline ahead of it', () => {
    const needsYou = (running: boolean) =>
      renderToStaticMarkup(
        <WorkspaceRow
          workspace={workspace}
          runnerLabel="wikova"
          active={false}
          offline={false}
          running={running}
          needsYou={2}
          onOpen={() => undefined}
        />,
      );
    const offline = renderToStaticMarkup(
      <WorkspaceRow
        workspace={workspace}
        runnerLabel="wikova"
        active={false}
        offline
        running
        needsYou={0}
        onOpen={() => undefined}
      />,
    );
    // The count and the dot sit at opposite ends of the row and say different things: the server
    // leaves the sessions waiting on you out of `running`, so the dot is other work.
    expect(needsYou(true)).toContain('tp-count needs-you');
    expect(needsYou(true)).toContain('tp-workspace-icon-running');
    // The drawer shows the same folder dot, so no spinner squeezes in front of the count there.
    expect(needsYou(true)).not.toContain('anticon-loading');
    expect(needsYou(false)).toContain('tp-count needs-you');
    expect(needsYou(false)).not.toContain('tp-workspace-icon-running');
    expect(offline).toContain('tp-workspace-icon-offline');
    expect(offline).not.toContain('tp-workspace-icon-running');
    expect(offline).not.toContain('anticon-loading');

    // The collapsed rail: the count in the avatar's top corner, activity in its bottom one.
    const rail = (running: boolean) =>
      renderToStaticMarkup(
        <WorkspaceStateMark compact offline={false} running={running} needsYou={2} />,
      );
    expect(rail(true)).toContain('tp-rail-badge needs-you');
    expect(rail(true)).toContain('tp-rail-running');
    expect(rail(false)).toContain('tp-rail-badge needs-you');
    expect(rail(false)).not.toContain('tp-rail-running');
    expect(styles).toMatch(/\.tp-rail-badge\s*\{[\s\S]*?top:\s*1px;[\s\S]*?right:\s*1px;/);
    expect(styles).toMatch(/\.tp-rail-running\s*\{[\s\S]*?right:\s*1px;[\s\S]*?bottom:\s*1px;/);
  });

  it('moves expanded offline state onto the folder and suppresses a stale running signal', () => {
    const expanded = renderToStaticMarkup(
      <WorkspaceRow
        workspace={workspace}
        runnerLabel="wikova"
        active={false}
        offline
        running
        needsYou={0}
        onOpen={() => undefined}
      />,
    );
    const compact = renderToStaticMarkup(
      <WorkspaceStateMark compact offline running needsYou={0} runnerLabel="wikova" />,
    );
    expect(expanded).toContain('tp-workspace-icon-offline');
    expect(expanded).toContain('sidebar-nav-icon-offline');
    expect(expanded).toContain('role="img"');
    expect(expanded).toContain('aria-label="wikova is offline"');
    expect(expanded).toContain('wikova is offline');
    expect(expanded).not.toContain('tp-workspace-offline');
    expect(expanded).not.toContain('>Offline<');
    expect(expanded).not.toContain('anticon-loading');
    expect(compact).toContain('tp-rail-offline');
    expect(compact).toContain('sidebar-nav-icon-offline');
    expect(compact).not.toContain('anticon-loading');
  });

  it('uses one priority order in expanded rows and the collapsed rail', () => {
    const expanded = renderToStaticMarkup(
      <WorkspaceRow
        workspace={workspace}
        runnerLabel="wikova"
        active={false}
        offline
        running
        needsYou={2}
        onOpen={() => undefined}
      />,
    );
    const compact = renderToStaticMarkup(
      <WorkspaceStateMark compact offline running needsYou={2} />,
    );
    expect(expanded).toContain('tp-count needs-you');
    expect(expanded).toContain('tp-workspace-icon-offline');
    expect(compact).toContain('tp-rail-badge needs-you');
    expect(expanded).toContain('aria-label="2 sessions need your reply"');
    expect(compact).toContain('aria-label="2 sessions need your reply"');
    expect(expanded).not.toContain('anticon-loading');
    expect(compact).not.toContain('anticon-loading');
    expect(expanded).toContain('sidebar-nav-icon-offline');
    expect(compact).not.toContain('sidebar-nav-icon-offline');

    const compactRunning = renderToStaticMarkup(
      <WorkspaceStateMark compact offline={false} running needsYou={0} />,
    );
    expect(compactRunning).toContain('tp-rail-running');
    expect(compactRunning).toContain('anticon-spin');
    expect(compactRunning).not.toContain('tp-rail-offline');
  });
});

describe('TasksSidePanel Workspaces header and default drag reorder', () => {
  const noop = () => undefined;

  it('heads the rows like Projects, replaces Edit with +, and hides + when there are no machines', () => {
    const emptyHead = renderToStaticMarkup(<WorkspacesHead count={9} open onToggle={noop} />);
    expect(emptyHead).toContain('class="tp-group-head"');
    expect(emptyHead).toContain('<span class="tp-group-name">Workspaces</span><span class="tp-count">9</span>');
    expect(emptyHead).toContain('anticon-caret-down');
    expect(emptyHead).not.toContain('tp-group-action');
    expect(emptyHead).not.toContain('tp-group-add');
    expect(source).toContain("<span className=\"tp-group-name\">{t('common.navProjects')}</span>");

    const withMachine = renderToStaticMarkup(
      <WorkspacesHead
        count={9}
        open
        onToggle={noop}
        onNewWorkspace={noop}
      />,
    );
    expect(withMachine).toContain('class="tp-group-add"');
    expect(withMachine).toContain('aria-label="New workspace"');
    expect(withMachine).not.toContain('Edit');
  });

  it('hides + until the header is hovered, focused via keyboard, or open, and keeps the drag grip hidden until keyboard focus, and swaps it in for the icon while dragging', () => {
    expect(styles).toMatch(/\.tp-group-add\s*\{[\s\S]*?color:\s*var\(--brand\);/);
    expect(styles).toMatch(/\.tp-group-add\s*\{[^}]*opacity:\s*0;/);
    expect(styles).toMatch(
      /\.tp-group-head:hover \.tp-group-add,\s*\.tp-group-add:focus-visible,\s*\.tp-group-add\[data-popup-open\]\s*\{\s*opacity:\s*1;/,
    );
    expect(styles).toMatch(/@media \(hover: none\)\s*\{\s*\.tp-group-add\s*\{\s*opacity:\s*1;/);
    expect(styles).not.toContain('.tp-group-action');
    expect(styles).toMatch(/\.tp-workspace-handle\s*\{[\s\S]*?opacity:\s*0;/);
    expect(styles).toMatch(
      /\.tp-workspace-handle:focus-visible\s*\{\s*opacity:\s*1;/,
    );
    expect(styles).not.toContain('.tp-workspace-sortable:hover .tp-workspace-handle');
    expect(styles).not.toMatch(/\.tp-workspace-handle:disabled\s*\{[^}]*opacity/);
    expect(styles).toMatch(/\.tp-workspace-sortable\.dragging \.tp-workspace-icon\s*\{\s*visibility:\s*hidden;/);
    expect(styles).toMatch(/\.tp-workspace-sortable\.dragging \.tp-workspace-handle\s*\{\s*left:\s*9px;\s*opacity:\s*1;/);
  });

  it('collapses needs-you counts into ⌘N and drops the selected blue while a workspace is dragged', () => {
    expect(source).toContain('onDragStart={() => setWorkspaceDragging(true)}');
    expect(source).toContain('needsYou={workspaceDragging ? 0 : (workspaceNeedsYou.get(a.id) ?? 0)}');
    expect(styles).toMatch(/\.tp-workspace-sortable\.dragging \.tp-item\s*\{[^}]*color:\s*var\(--text-1\);/);
    expect(styles).toMatch(/\.tp-workspace-sortable\.dragging \.tp-item \.tp-count\s*\{\s*color:\s*var\(--text-3\);/);
  });

  it('makes every openable row draggable by default and saves drops through the reorder endpoint', () => {
    expect(source).not.toContain('editingWorkspaces');
    expect(source).toContain('return workspaceIsOpenable(a) ? (');
    expect(source).toContain("api<Workspace[]>('/workspaces/reorder', { method: 'POST', body: { ids } })");
    expect(source).toContain(`message.error(t('projects.listReorderFailed'), e.message)`);
  });
});

describe('TasksSidePanel project rows', () => {
  const row = (over: Partial<Parameters<typeof ProjectRow>[0]['project']> = {}, active = false) =>
    renderToStaticMarkup(
      <ProjectRow
        project={{
          id: '0196a000-0000-7000-8000-000000000001',
          title: 'Wikids AI 游戏模块：狼人杀 MVP',
          status: 'OPEN',
          createdAt: '2026-08-01T00:00:00.000Z',
          lastActivityAt: '2026-09-26T12:00:00.000Z',
          buckets: { running: 0 },
          attention: { ownerItems: [] },
          ...over,
        }}
        active={active}
        onOpen={() => {}}
      />,
    );

  it('is a row with a quiet dot in the icon column, the title, and nothing at the far end', () => {
    const html = row();
    expect(html).toContain('class="tp-item tp-project "');
    // The dot takes the icon column the Workspace folders stand in, so the title lines up with the
    // Workspace names above it instead of indenting past them.
    expect(html).toContain('<span class="tp-ico tp-project-mark"><span class="tp-list-dot "></span></span>');
    expect(html).toContain('<span class="tp-label">Wikids AI 游戏模块：狼人杀 MVP</span>');
    expect(html).not.toContain('tp-count');
  });

  it('breathes the dot for a running task or a working coordinator alike', () => {
    expect(row({ buckets: { running: 1 } })).toContain('class="tp-list-dot running" aria-label="Work in flight" data-tip="Work in flight"');
    expect(row({ coordinatorActivity: { working: true, lastTurnAt: null } })).toContain(
      'class="tp-list-dot running"',
    );
    expect(row({ coordinatorActivity: { working: false, lastTurnAt: null } })).not.toContain('running');
  });

  it('keeps the project active while a landing or project merge is queued or running', () => {
    expect(row({ integration: { line: 'PROJECT_BRANCH', ref: 'project/x', activeJobCount: 1 } }))
      .toContain('class="tp-list-dot running" aria-label="Work in flight" data-tip="Work in flight"');
    expect(row({ integration: { line: 'PROJECT_BRANCH', ref: 'project/x', activeJobCount: 0 } }))
      .not.toContain('tp-list-dot running');
  });

  it('counts what waits on you in the workspace rows’ amber pill, beside the dot', () => {
    const html = row({
      buckets: { running: 1 },
      attention: {
        ownerItems: [
          { kind: 'PROMOTION_APPROVAL', count: 1, oldestWaitingSince: '2026-09-26T12:00:00.000Z' },
          { kind: 'COORDINATOR_QUESTION', count: 2, oldestWaitingSince: '2026-09-26T12:24:00.000Z' },
        ],
      },
    });
    expect(html).toContain('class="tp-count needs-you" aria-label="3 waiting on you" data-tip="3 waiting on you">3</span>');
    expect(html).toContain('tp-list-dot running');
  });

  it('lights as the open one', () => {
    expect(row({}, true)).toContain('class="tp-item tp-project active"');
  });

  it('keeps the dot to the icon column’s own width, with no inset pushing the title right', () => {
    expect(styles).toMatch(/\.tp-project-mark \{[^}]*width: 16px;[^}]*justify-content: center;/);
    expect(styles).toMatch(/\.tp-project-mark \.tp-list-dot \{\s*margin-right: 0;/);
    expect(styles).not.toMatch(/\.tp-item\.inset \{/);
  });
});
