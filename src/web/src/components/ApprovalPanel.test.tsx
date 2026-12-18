// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApprovalPanel, rememberRulesFor, CREATE_CRITERIA_CONFIRMED_AT_START, PROVIDER_CHANGE_NOTE, PROVIDER_MODELS_REPLACE, WORKSPACE_WRITE_NOTE, contextSize, decliningPrefix } from './ApprovalPanel';
import type { ApprovalInfo } from '../api';
import { decisionRowKey, type PendingDecisionQueue, type PendingDecisionRow } from './DecisionRail';
import { DECISION_CONFIRM_ACTION } from './EvidenceDecisionCard';
import { OWNER_SEND_BACK_ACTION } from './OwnerConfirmationCard';
import type { Runner } from './TasksSidePanel';

// The census at the bottom of this file mounts the real session page. It reaches the server through
// `api()`, and seeds its transcript through `getSessionEventPage` and its pending questions through
// `listApprovals` — both of which call the module's own `api` rather than the export, so all three
// are replaced. The cards above reach none of them.
vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return { ...actual, api: vi.fn(), getSessionEventPage: vi.fn(), listApprovals: vi.fn() };
});
// jsdom has no IndexedDB, and a cached transcript would seed the page instead of the stub.
vi.mock('../lib/transcriptStore', () => ({
  loadTranscript: async () => null,
  saveTranscript: async () => {},
}));
// A batch card's picture is the project page's own canvas (React Flow and all), which jsdom cannot
// lay out — so the canvas is a stub here. What it records is the two things the card is responsible
// for: WHICH marks the canvas was handed, and whether anything reached for the canvas at all. The
// card fetches it through a `lazy()` boundary, so a card nobody has rendered must not import it.
const canvas = vi.hoisted(() => ({
  imported: false,
  marks: [] as Array<{ title: string; workState?: string }>,
}));
vi.mock('./ProjectDependencyGraph', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./ProjectDependencyGraph')>();
  const { createElement } = await import('react');
  canvas.imported = true;
  return {
    ...actual,
    ProjectDependencyGraph: ({ data }: { data: { marks: Array<{ title: string; workState?: string }> } }) => {
      canvas.marks = data.marks;
      return createElement('div', { 'data-testid': 'project-canvas' });
    },
  };
});

const { api, getSessionEventPage, listApprovals } = await import('../api');
const apiMock = vi.mocked(api);
const seedMock = vi.mocked(getSessionEventPage);
const approvalsMock = vi.mocked(listApprovals);
const { WorkspaceView } = await import('./WorkspaceView');
const { encodeId } = await import('../lib/idCodec');

const dagApproval = (over: Record<string, unknown> = {}): ApprovalInfo =>
  ({
    id: 'a1',
    toolName: 'orbit_dag_change',
    input: {
      listId: 'l1',
      note: '把 WARC 转换拆开并行跑，它不依赖去重完成。',
      preview: {
        listTitle: 'FineWeb CC-MAIN-2025-26',
        ops: [
          {
            op: 'remove',
            taskTitle: '[W 009/250] 000_00008.parquet → WARC',
            dependsOnTitle: '[D] 全局去重',
            noop: false,
          },
          { op: 'add', taskTitle: '[W 010/250] → WARC', dependsOnTitle: '[S] 采样校验', noop: true },
        ],
        changes: [
          { taskId: 't1', title: '[W 009/250] 000_00008.parquet → WARC', from: 'BLOCKED', to: 'NONE' },
        ],
        becomingRunnable: 40,
        becomingBlocked: 0,
        effectiveCount: 1,
        edgesBefore: 312,
        edgesAfter: 311,
      },
      ...(over.input as object),
    },
    ...over,
  }) as ApprovalInfo;

const render = (a: ApprovalInfo) => renderToStaticMarkup(<ApprovalPanel approval={a} onDecide={() => {}} />);

const batchApproval = (preview: Record<string, unknown>): ApprovalInfo =>
  ({ id: 'b1', toolName: 'orbit_task_batch', input: { preview } }) as ApprovalInfo;

describe('a plan to approve', () => {
  it('keeps a word of its code whole, as a reply does (lib/codeWords)', () => {
    const html = render({ id: 'p1', toolName: 'ExitPlanMode', input: { plan: '先预览、`--enable_part_writer` 再构建' } } as ApprovalInfo);
    expect(html).toContain('<span class="code-break"></span><code><span class="code-word">--enable_part_writer</span></code>');
  });
});

describe('single create approval', () => {
  const create = (toolName: string, input: Record<string, unknown>): ApprovalInfo =>
    ({ id: 'c1', toolName, input }) as ApprovalInfo;

  it('shows the coordinator mode and a folded brief on project cards', () => {
    const input = { title: 'New', brief: 'A self-contained brief', coordinator: { mode: 'new', currentProject: { title: 'Existing' }, workspace: { name: 'Home' }, engine: 'codex' } };
    const html = render(create('orbit_project_create', input));
    expect(html).toContain('This session coordinates Existing and stays with it. Approving creates this project and opens a new coordinator session in Home.');
    expect(html).toContain('the brief (22 characters)');
    expect(html).toContain('<details class="create-fold"');
    expect(render(create('orbit_project_create', { ...input, coordinator: { mode: 'bind' } }))).toContain('This session becomes this project&#x27;s coordinator.');
    expect(render(create('orbit_project_create', { ...input, coordinator: { mode: 'new', currentProject: null, workspace: { name: 'Home' } } }))).toContain('Approving creates this project and opens a new coordinator session in Home.');
  });

  it('links a settled project to its current coordinator, or its project', () => {
    const project = '34ZZn8fmemArxvl2CsCFp';
    const session = '34ZaIKKTQq8IdW0pn90xH';
    const card = { ...create('orbit_project_create', { title: 'New' }), status: 'ALLOWED' as const, createdProject: { id: project, coordinatorSessionId: session } };
    const settled = (a: ApprovalInfo) => renderToStaticMarkup(<MemoryRouter><ApprovalPanel approval={a} onDecide={() => {}} /></MemoryRouter>);
    expect(settled(card)).toContain(`href="/sessions/${session}"`);
    expect(settled(card)).toContain('Created · Open coordinator');
    expect(settled({ ...card, createdProject: { id: project, coordinatorSessionId: null } })).toContain(`href="/projects/${project}"`);
  });

  it('leads with the consequence, then the name, then what would settle it', () => {
    const html = render(
      create('orbit_task_create', {
        title: 'Fix login redirect',
        description: 'Users land on **/404** after signing in.',
        acceptanceCriteria: 'Signing in lands on /home',
        completionCriterion: 'EXECUTABLE',
        projectId: 'p1',
        // The runner's own preview of the write — the same report the batch card reads.
        preview: {
          taskCount: 1,
          startingNow: 1,
          blocked: 0,
          needsManualStart: 0,
          notDispatchable: 0,
          lists: [{ id: 'l1', title: 'Backlog' }],
          tasks: [{ title: 'Fix login redirect' }],
        },
      }),
    );

    // The header carries the count, exactly as the batch card's does; the task's own name is the
    // card's first row, where it can wrap instead of being truncated to fit a header.
    expect(html).toContain('Confirm: create 1 task?');
    expect(html).toContain('<p class="create-title">Fix login redirect</p>');
    // The consequence first, from the preview the runner attached.
    expect(html).toContain('1 starts running within the minute');
    expect(html).toContain('into Backlog · EXECUTABLE');
    // The description is written for the agent that will execute the task, so it is folded — with
    // its length on the label, and the Markdown intact behind the fold rather than gone.
    expect(html).toContain('<details class="create-fold">');
    expect(html).toContain('the description (40 characters)');
    expect(html).not.toContain('<details class="create-fold" open');
    expect(html).toContain('<strong>/404</strong>');
    // The owner's own standard stays on the card: it is what they are agreeing to.
    expect(html).toContain('Done when');
    expect(html).toContain('Signing in lands on /home');
    expect(html).toContain('Create it');
    // Not creating it is the question card's own control, because the press does what that press
    // does: it hands "not this, and here is what instead" to the composer (`decliningPrefix`).
    expect(html).toContain('Chat about this');
    // The raw tool name over a JSON dump is exactly what this card replaces.
    expect(html).not.toContain('orbit_task_create');
  });

  it('says nothing about running when the runner attached no preview', () => {
    // An older runner, or a preview read that failed: the card loses its pill and keeps everything
    // else. It must not invent "0 start running within the minute" for a task nobody counted.
    const html = render(
      create('orbit_task_create', { title: 'Fix login redirect', description: 'why' }),
    );
    expect(html).toContain('Confirm: create 1 task?');
    expect(html).not.toContain('running within the minute');
    expect(html).not.toContain('dag-approval-impact');
  });

  it('folds a long acceptance criteria at the ceiling the owner card uses, and offers the rest', () => {
    const long = 'x'.repeat(300);
    const html = render(
      create('orbit_task_create', { title: 't', acceptanceCriteria: long }),
    );
    expect(html).toContain(`>${'x'.repeat(240)}…</p>`);
    expect(html).toContain('Show all');
  });

  it('names the project and lists the criteria it states', () => {
    const html = render(
      create('orbit_project_create', {
        title: 'Checkout rewrite',
        goal: 'One-page checkout',
        acceptanceCriteriaItems: [{ text: 'p95 under 1s', verificationMethod: 'dashboard' }],
      }),
    );

    expect(html).toContain('Confirm: create project “Checkout rewrite”?');
    // A project has no count to lead with, so its name stays in the header — and its goal is folded
    // under the noun that names it, never called a description.
    expect(html).toContain('the goal (17 characters)');
    expect(html).toContain('One-page checkout');
    // A project's criteria are a declared list of assertions, and the list is what makes them
    // readable, so they are not flattened into the sentence a task's criteria becomes.
    expect(html).toContain('<li>p95 under 1s</li>');
  });

  /**
   * Approving the create is not confirming the criteria: the start card asks that, with the plan in
   * front of the owner. So the card says so right under them — and only on a project, since a
   * task's criteria are confirmed by nobody at start.
   */
  it('says under a project’s criteria that they are confirmed when the project starts, and not on a task', () => {
    const html = render(
      create('orbit_project_create', {
        title: 'Checkout rewrite',
        goal: 'One-page checkout',
        acceptanceCriteriaItems: [{ text: 'p95 under 1s', verificationMethod: 'dashboard' }],
      }),
    );
    expect(CREATE_CRITERIA_CONFIRMED_AT_START).toBe('You’ll confirm these when the project starts.');
    expect(html).toContain(`<p class="create-criteria-note">${CREATE_CRITERIA_CONFIRMED_AT_START}</p>`);
    // Right under the list, not somewhere else on the card.
    expect(html.indexOf(CREATE_CRITERIA_CONFIRMED_AT_START)).toBeGreaterThan(html.indexOf('<li>p95 under 1s</li>'));

    const task = render(create('orbit_task_create', { title: 't', acceptanceCriteria: 'Signing in lands on /home' }));
    expect(task).toContain('Signing in lands on /home');
    expect(task).not.toContain(CREATE_CRITERIA_CONFIRMED_AT_START);
    // A project with no criteria says nothing about confirming them.
    expect(render(create('orbit_project_create', { title: 'Empty', goal: 'g' })))
      .not.toContain(CREATE_CRITERIA_CONFIRMED_AT_START);
  });

  it('offers no standing yes', () => {
    // Every create is its own decision; "always allow" would switch the owner's rule off.
    for (const toolName of ['orbit_task_create', 'orbit_project_create']) {
      expect(render(create(toolName, { title: 't' }))).not.toContain('Always allow');
    }
    // The same render of an ordinary tool still offers it, so the absence above is the card's doing.
    expect(render(create('Read', { file_path: '/x' }))).toContain('Always allow');
  });
});

describe('provider write approval', () => {
  const write = (toolName: string, input: Record<string, unknown>): ApprovalInfo =>
    ({ id: 'p1', toolName, input }) as ApprovalInfo;

  it('offers no standing yes', () => {
    // A rule here would let the next write name any endpoint and key without anyone asked.
    for (const toolName of ['orbit_provider_create', 'orbit_provider_update', 'orbit_provider_delete']) {
      expect(render(write(toolName, { slug: 'local-vllm' }))).not.toContain('Always allow');
    }
  });

  it('shows the provider as it would be written, the key only as set', () => {
    const html = render(
      write('orbit_provider_create', {
        label: 'Local vLLM',
        baseUrl: 'http://127.0.0.1:8000',
        apiKey: '(set — not shown)',
      }),
    );
    expect(html).toContain('🔌 Confirm: add provider “Local vLLM”?');
    expect(html).toContain('http://127.0.0.1:8000');
    // The key is a fact on the card, never a value — not even the runner's placeholder for it.
    expect(html).toContain('Set — not shown');
    expect(html).not.toContain('(set — not shown)');
    expect(html).toContain('Add it');
  });

  it('reads an update as its fields and models, not as JSON', () => {
    const html = render(
      write('orbit_provider_update', {
        slug: 'ollama-hpc-responses',
        models: [
          { label: 'Qwen3.8 27B (Ollama, 64K)', value: 'qwen3.8:27b', contextWindow: 65536 },
          { label: 'Qwen3 Coder 30B (Ollama, 64K)', value: 'qwen3-coder:30b', contextWindow: 65536 },
        ],
        defaultModel: 'qwen3.8:27b',
      }),
    );
    expect(html).toContain('🔌 Confirm: change provider “ollama-hpc-responses”?');
    expect(html).not.toContain('"slug"');
    expect(html).toContain('<dt>Default model</dt>');
    expect(html).toContain(PROVIDER_MODELS_REPLACE);
    expect(html).toContain('Qwen3 Coder 30B (Ollama, 64K) · 64K context');
    // The default is marked on its own row and no other.
    expect(html.match(/provider-write-default/g)).toHaveLength(1);
    expect(html.indexOf('provider-write-default')).toBeLessThan(html.indexOf('qwen3-coder:30b'));
    expect(html).toContain(PROVIDER_CHANGE_NOTE);
    expect(html).toContain('Save changes');
    // Nothing the write leaves alone is drawn as if it were written.
    expect(html).not.toContain('Base URL');
    expect(html).not.toContain('API key');
  });

  it('names a delete and keeps a field it has no name for', () => {
    expect(render(write('orbit_provider_delete', { slug: 'old' }))).toContain('🔌 Confirm: delete provider “old”?');
    expect(render(write('orbit_provider_delete', { slug: 'old' }))).toContain('Delete it');
    expect(render(write('orbit_provider_update', { slug: 's', extraField: 3 }))).toContain('extraField');
  });

  it('says a context window the way the model menu does', () => {
    expect(contextSize(65536)).toBe('64K');
    expect(contextSize(200000)).toBe('200K');
    expect(contextSize(1048576)).toBe('1M');
    expect(contextSize(1000000)).toBe('1M');
  });
});

describe('runner and workspace delete approval', () => {
  const card = (toolName: string, input: Record<string, unknown>): ApprovalInfo =>
    ({ id: 'd1', toolName, input }) as ApprovalInfo;
  // As the server files it: its own reading of the runner, never the asker's words.
  const runner = (over: Record<string, unknown> = {}) =>
    card('orbit_runner_delete', {
      runnerId: '019fe1dd-3f39-7610-8e5d-507e36a4ea9b',
      name: 'instance-20261027-071926',
      displayName: null,
      online: false,
      lastHeartbeatAt: new Date(Date.now() - 6 * 3_600_000 - 60_000).toISOString(),
      workspaces: [{ id: '019fe1dd-3f39-7610-8e5d-507e36a4ea9c', name: 'c2b-loadtest', workDir: null }],
      ...over,
    });

  it('names the runner, where it stands, and every workspace that goes with it', () => {
    const html = render(runner());
    expect(html).toContain('Confirm: delete runner “instance-20261027-071926”?');
    expect(html).toContain('Offline · last seen 6h ago');
    expect(html).toContain('Deleted with it');
    expect(html).toContain('c2b-loadtest');
    expect(html).toContain('This removes the runner and its workspaces from your account. Re-register the machine to add it back.');
    expect(html).toContain('Delete it');
    // Declining is "not this, and here is what instead", as it is on Orbit's other asks.
    expect(html).toContain('Chat about this');
    expect(html).not.toContain('orbit_runner_delete');
  });

  it('distinguishes GitHub detachments from local-folder removal', () => {
    const workspaceImpact = 'This detaches the runner from 1 GitHub workspace and removes 0 local-folder workspaces from your account.';
    const html = render(runner({ workspaces: [], workspaceImpact }));
    expect(html).toContain(workspaceImpact);
    expect(html).not.toContain('No workspaces are bound to it.');
    expect(html).not.toContain('removes the runner and its workspaces');
  });

  it('calls a runner by the name the app shows, and says when nothing goes with it', () => {
    const html = render(runner({ displayName: 'Build box', online: true, workspaces: [] }));
    expect(html).toContain('Confirm: delete runner “Build box”?');
    expect(html).toContain('>Online<');
    expect(html).toContain('No workspaces are bound to it.');
    expect(html).not.toContain('Deleted with it');
  });

  it("names a workspace's runner and folder, and says it is not erased", () => {
    const html = render(card('orbit_agent_delete', {
      agentId: '019fe1dd-3f39-7610-8e5d-507e36a4ea9c',
      name: 'c2b-loadtest',
      workDir: '/srv/loadtest',
      runner: { id: '019fe1dd-3f39-7610-8e5d-507e36a4ea9b', name: 'instance-20261027-071926', displayName: null },
    }));
    expect(html).toContain('Confirm: delete workspace “c2b-loadtest”?');
    expect(html).toContain('On instance-20261027-071926');
    expect(html).toContain('/srv/loadtest');
    expect(html).toContain('its sessions and tasks are kept and stay linked to it');
    expect(html).not.toContain('orbit_agent_delete');
  });

  it('offers no standing yes', () => {
    // The server deletes only on a card a person answered: a rule would answer nothing.
    expect(render(runner())).not.toContain('Always allow');
    expect(render(card('orbit_agent_delete', { name: 'c2b-loadtest' }))).not.toContain('Always allow');
  });

  it('says what is kept when it is declined', () => {
    expect(decliningPrefix('orbit_runner_delete')).toBe('Keeping it: ');
    expect(decliningPrefix('orbit_agent_delete')).toBe('Keeping it: ');
  });
});

describe('browser clear logins approval', () => {
  // As the server files it (runner-api/runner-browser-clear-approval.ts): its own copy and the Orbit Cloud runner.
  const card = {
    id: 'b1', toolName: 'orbit_browser_clear_logins',
    input: {
      description: 'Clear saved logins on the Orbit Cloud runner: the browser stops, and every saved login on the runner is '
        + 'removed. Every site signed in to there is signed out, for you and for every agent on the runner.',
      runnerId: '019fe1dd-3f39-7610-8e5d-507e36a4ea9b',
      runnerName: 'Orbit Cloud',
    },
  } as ApprovalInfo;

  it('says the browser stops and every saved login on the runner is removed', () => {
    expect(render(card)).toContain('the browser stops, and every saved login on the runner is removed');
  });

  it('offers no standing yes, and says what is kept when declined', () => {
    expect(rememberRulesFor(card)).toEqual([]);
    expect(render(card)).not.toContain('Always allow');
    expect(decliningPrefix('orbit_browser_clear_logins')).toBe('Keeping the saved logins: ');
  });
});

describe('Antigravity hooks trust approval', () => {
  // As the server files it (apiserver sessions/agy-hook-trust.ts): its own reading of the file's bytes.
  const content = JSON.stringify({
    rico: { PreToolUse: [{ matcher: 'delegate|session_create', hooks: [{ type: 'command', command: '/home/orbit/.local/bin/rico-guard-agy --strict', timeout: 10 }] }] },
  });
  const sha = `3f9a${'0'.repeat(56)}c21e`;
  const card = {
    id: 'h1', sessionId: 's1', toolName: 'orbit_agy_hooks_trust', status: 'PENDING', createdAt: new Date(0).toISOString(),
    input: {
      path: '/home/orbit/eric/.agents/hooks.json',
      sha256: sha,
      content,
      hooks: [{ group: 'rico', matcher: 'delegate|session_create', command: '/home/orbit/.local/bin/rico-guard-agy --strict', timeoutSeconds: 10 }],
      executables: [{ path: '/home/orbit/.local/bin/rico-guard-agy', sha256: `ab12${'1'.repeat(56)}cd34` }],
      runnerId: '019fe1dd-3f39-7610-8e5d-507e36a4ea9b',
      runnerName: 'instance-1',
    },
  } as ApprovalInfo;
  const text = (el: Element) => el.textContent ?? '';
  let host: HTMLDivElement;
  let root: Root;
  const mount = (onDecide: (...args: unknown[]) => void, answerable = true) => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root.render(<ApprovalPanel approval={card} onDecide={onDecide} active answerable={answerable} />));
  };
  const button = (label: string) =>
    [...host.querySelectorAll('button')].find((b) => text(b).trim() === label) as HTMLButtonElement | undefined;
  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
  });

  it('shows the file, each hook’s whole command line and what it runs before, and the program pinned with it', () => {
    const html = render(card);
    expect(html).toContain('Antigravity found hooks in this folder');
    expect(html).toContain('/home/orbit/eric/.agents/hooks.json runs these before the session&#x27;s tool calls:');
    expect(html).toContain('Before delegate and session_create calls · timeout 10s');
    expect(html).toContain('/home/orbit/.local/bin/rico-guard-agy --strict');
    expect(html).toContain('Programs pinned with it');
    expect(html).toContain('sha256 ab12…cd34');
    expect(html).toContain('A trusted hook can block a tool call, never approve one');
    expect(html).toContain('Waiting for you · message held');
  });

  it('offers Review and trust, Open file and Use Bypass for this session, and no standing yes or Reject', () => {
    mount(() => {});
    expect([...host.querySelectorAll('button')].map((b) => text(b).trim())).toEqual([
      'Review and trust', 'Open file', 'Use Bypass for this session',
    ]);
    expect(rememberRulesFor(card)).toEqual([]);
    // Trust is pressed, never typed past: the card shows no Enter hint.
    expect(host.querySelector('.approval-kbd')).toBeNull();
  });

  it('Open file shows the bytes the SHA-256 is of, and decides nothing', () => {
    const decided = vi.fn();
    mount(decided);
    expect(text(host)).not.toContain('"PreToolUse"');
    act(() => button('Open file')!.click());
    expect(text(host)).toContain(content);
    expect(text(host)).toContain('sha256 3f9a…c21e');
    expect(button('Hide file')).toBeDefined();
    expect(decided).not.toHaveBeenCalled();
  });

  it('Review and trust allows; Use Bypass denies with useBypass and trusts nothing', () => {
    const decided = vi.fn();
    mount(decided);
    act(() => button('Review and trust')!.click());
    expect(decided).toHaveBeenLastCalledWith('h1', 'allow');
    act(() => button('Use Bypass for this session')!.click());
    expect(decided).toHaveBeenLastCalledWith('h1', 'deny', undefined, undefined, undefined, undefined, undefined, true);
  });

  it('on a runner that cannot run Bypass, Use Bypass is disabled and the card says why', () => {
    const rooted = { ...card, input: { ...(card.input as object), bypassUnavailable: true } } as ApprovalInfo;
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root.render(<ApprovalPanel approval={rooted} onDecide={() => {}} active />));
    expect(button('Use Bypass for this session')!.disabled).toBe(true);
    expect(button('Review and trust')!.disabled).toBe(false);
    expect(text(host)).toContain('This runner runs as root, so its sessions can’t use Bypass.');
  });

  it('on the session that created the one asking, names that session, and Use Bypass says which one it changes', () => {
    const child = { ...card, childSession: { id: '019fe1dd-3f39-7610-8e5d-507e36a4ea9c', title: 'Port the parser' } } as ApprovalInfo;
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root.render(<MemoryRouter><ApprovalPanel approval={child} onDecide={() => {}} active /></MemoryRouter>));
    const line = host.querySelector('.approval-card > .approval-subagent')!;
    expect(text(line)).toBe('Session · Port the parser');
    expect(line.querySelector('a')!.getAttribute('href')).toBe(`/sessions/${encodeId(child.childSession!.id)}`);
    expect(button('Use Bypass for that session')).toBeDefined();
    expect(button('Use Bypass for this session')).toBeUndefined();
  });

  it('asked by a SubAgent, names it', () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root.render(<ApprovalPanel approval={card} onDecide={() => {}} active subagent="Fix the flaky test" />));
    expect(text(host.querySelector('.approval-card > .approval-subagent')!)).toBe('Agent · Fix the flaky test');
    expect(button('Review and trust')!.disabled).toBe(false);
  });

  it('a card nobody is waiting on can still be read, not answered', () => {
    mount(() => {}, false);
    expect(button('Review and trust')!.disabled).toBe(true);
    expect(button('Use Bypass for this session')!.disabled).toBe(true);
    expect(button('Open file')!.disabled).toBe(false);
    expect(text(host)).not.toContain('Waiting for you');
  });
});

describe('workspace write approval', () => {
  const card = (toolName: string, input: Record<string, unknown>): ApprovalInfo =>
    ({ id: 'w1', sessionId: 's1', toolName, input, status: 'PENDING', createdAt: new Date(0).toISOString() }) as ApprovalInfo;
  const update = (over: Record<string, unknown> = {}, changes: Record<string, unknown> = {}) => card('orbit_agent_update', {
    agentId: '019fe1dd-3f39-7610-8e5d-507e36a4ea9c',
    name: 'nightly-build',
    workDir: '/srv/build',
    runner: { id: '019fe1dd-3f39-7610-8e5d-507e36a4ea9b', name: 'instance-1', displayName: 'Build box' },
    envRemoved: [],
    writeSalt: 'salt',
    writeDigest: 'digest',
    changes,
    ...over,
  });
  const render = (a: ApprovalInfo) => renderToStaticMarkup(
    <ApprovalPanel approval={a} onDecide={() => {}} />,
  );

  it('names the workspace, and each variable by name and whole value', () => {
    const value = `sk-${'x'.repeat(4000)}`;
    const html = render(update({ envRemoved: ['OLD_TOKEN'] }, { env: { API_KEY: value, REGION: 'eu' } }));
    expect(html).toContain('Confirm: change workspace “nightly-build”?');
    expect(html).toContain('On Build box');
    expect(html).toContain('/srv/build');
    expect(html).toContain('Environment variables');
    expect(html).toContain(`API_KEY=${value}`);
    expect(html).toContain('REGION=eu');
    expect(html).toContain('Variables removed');
    expect(html).toContain('OLD_TOKEN');
    expect(html).toContain(WORKSPACE_WRITE_NOTE.slice(0, 40));
    expect(html).toContain('Save changes');
    expect(html).toContain('is-plan');
    expect(html).not.toContain('orbit_agent_update');
    expect(html).not.toContain('digest');
  });

  it('says what the folder, the prompts, the runner and the worktree become', () => {
    const html = render(update({}, {
      workDir: '/srv/other',
      systemPrompt: 'Answer in French.',
      appendSystemPrompt: 'And briefly.',
      runner: { id: 'r2', name: 'gpu-2', displayName: null },
      enableWorktree: false,
      name: 'renamed',
      description: 'builds at night',
      defaultMergeTarget: 'develop',
    }));
    for (const line of ['Working directory', '/srv/other', 'Base instructions', 'Answer in French.', 'Runtime instructions',
      'And briefly.', 'Runner', 'gpu-2', 'Worktree', 'Sessions run in the shared folder', 'Name', 'renamed', 'Description',
      'builds at night', 'Merge target', 'develop']) {
      expect(html).toContain(line);
    }
    expect(html).not.toContain('Environment variables');
  });

  it('says so when a field or the whole map is being cleared', () => {
    const html = render(update({ envRemoved: ['A', 'B'] }, { env: {}, systemPrompt: '' }));
    expect(html).toContain('No variables');
    expect(html).toContain('Cleared');
  });

  it('reads a create as a create', () => {
    const html = render(card('orbit_agent_create', {
      agentId: null, name: 'one-off', workDir: null, runner: { id: 'r1', name: 'hpc', displayName: null }, envRemoved: [],
      changes: { name: 'one-off', env: { FCM_KEY: 'k' }, workDir: '/srv/new', enableWorktree: true },
    }));
    expect(html).toContain('Confirm: create workspace “one-off”?');
    expect(html).toContain('On hpc');
    expect(html).toContain('FCM_KEY=k');
    expect(html).toContain('Each session gets its own git worktree');
    expect(html).toContain('Create it');
    expect(html).not.toContain('>Name<');
  });

  it('offers no standing yes, in any session', () => {
    for (const a of [update({}, { env: { A: 'b' } }), card('orbit_agent_create', { name: 'x', changes: { env: { A: 'b' } } })]) {
      expect(render(a)).not.toContain('Always allow');
    }
  });

  it('shows all a card holds when a server that predates it filed what the asker sent', () => {
    const html = render(card('orbit_agent_update', { agentId: 'w1', env: { API_KEY: 'sk-1' }, workDir: '/srv/other' }));
    expect(html).toContain('orbit_agent_update');
    expect(html).toContain('API_KEY');
    expect(html).toContain('sk-1');
    expect(html).toContain('/srv/other');
    expect(html).not.toContain('Always allow');
  });

  it('says what is kept when it is declined', () => {
    expect(decliningPrefix('orbit_agent_update')).toBe('Leaving it as it is: ');
    expect(decliningPrefix('orbit_agent_create')).toBe('Not creating: ');
  });
});

describe('merge-check skip approval', () => {
  const skip = (over: Record<string, unknown> = {}): ApprovalInfo =>
    ({
      id: 's1',
      toolName: 'orbit_integration_skip_merge_check',
      input: {
        projectId: 'p1',
        projectTitle: 'Checkout rewrite',
        taskId: 't1',
        taskTitle: 'Port the payment form',
        checkCommand: 'npm test && go test ./...',
        failure: 'Checks failed on the combined tree: the merge check exited 1 (expected 0)',
        generation: '1',
        reason: '本机 bash 3.2 没有 mapfile，也没有 GNU `timeout`，这条命令在这里必红。',
        ...(over.input as object),
      },
      ...over,
    }) as ApprovalInfo;

  it('leads with the command that would not run, then the agent\'s claim about it', () => {
    const html = render(skip());

    expect(html).toContain('Confirm: land Port the payment form without the merge check?');
    expect(html).toContain('In Checkout rewrite');
    // The command itself, verbatim: the decision is whether THAT command should hold up THAT
    // landing, and a card that paraphrased it would be asking about something nobody can see.
    expect(html).toContain('npm test &amp;&amp; go test ./...');
    // What it said last time, and that it did not run this time.
    expect(html).toContain('the merge check exited 1 (expected 0)');
    expect(html).toContain('This landing runs without the merge check');
    // The agent's reason is marked as the agent's, because it is a claim being judged.
    expect(html).toContain('The agent says this red is the check');
    expect(html).toContain('GNU');
    expect(html).toContain('Land it without the check');
    // Once, said on the card: a skip is not the project's check being turned off.
    expect(html).toContain('Once, and only this landing');
    // Declining is "not this, and here is what instead", as it is on Orbit's other asks.
    expect(html).toContain('Chat about this');
    expect(html).not.toContain('orbit_integration_skip_merge_check');
  });

  it('offers no standing yes', () => {
    // "Always let this conversation land past the check" is every later landing unchecked, which is
    // the project's setting — not a rule one card may leave behind.
    expect(render(skip())).not.toContain('Always allow');
  });

  it('says what is not being skipped when it is declined', () => {
    expect(decliningPrefix('orbit_integration_skip_merge_check')).toBe('Checking it after all: ');
  });

  it('says every merge into the project’s main branch is still checked, main as before', () => {
    const note = (html: string) => /<p class="create-criteria-note">([\s\S]*?)<\/p>/.exec(html)?.[1];
    const said = (main: string) => 'Once, and only this landing: the project’s check command is unchanged, '
      + `and the next landing and every merge into ${main} are checked as before.`;
    expect(note(render(skip({ input: { mainBranch: 'master' } })))).toBe(said('master'));
    // Main by name, no repository bound (null) and a runner that predates the field (absent).
    for (const input of [{ mainBranch: 'main' }, { mainBranch: null }, {}]) {
      expect(note(render(skip({ input }))), JSON.stringify(input)).toBe(said('main'));
    }
  });
});

describe('blocker resolution approval', () => {
  const resolve = (over: Record<string, unknown> = {}): ApprovalInfo =>
    ({
      id: 'r1',
      toolName: 'orbit_blocker_resolve',
      input: {
        projectId: 'p1',
        projectTitle: 'Checkout rewrite',
        blockerId: 'blk-1',
        reason: '这条豁免的活已经合进 **main**，判据按原样满足了。',
        blocker: {
          id: 'blk-1',
          kind: 'HUMAN_DECISION_REQUIRED',
          owner: 'USER',
          requiredAction: '请读那段豁免理由并裁定它成不成立，再决定合不合入。',
          subjectType: 'TASK',
          subjectTitle: 'Port the payment form',
        },
        ...(over.input as object),
      },
      ...over,
    }) as ApprovalInfo;

  it('shows what the blocker asked for, then what the agent says has changed', () => {
    const html = render(resolve());

    expect(html).toContain('Confirm: this no longer blocks Checkout rewrite?');
    expect(html).toContain('About Port the payment form');
    // The blocker's own sentence — the thing a person was asked to do — is on the card. Without it
    // the owner is answering "resolve blk-1?", which is not a question anyone can rule on.
    expect(html).toContain('请读那段豁免理由并裁定它成不成立');
    // And the agent's claim is marked as the agent's, because it is what is being judged.
    expect(html).toContain('The agent says it no longer blocks');
    expect(html).toContain('<strong>main</strong>');
    expect(html).toContain('Resolve it');
    // Declining is "not this, and here is what instead", as it is on Orbit's other asks.
    expect(html).toContain('Chat about this');
    expect(html).not.toContain('orbit_blocker_resolve');
  });

  it('offers no standing yes', () => {
    // "Always let this session clear whatever stops its project" is the one rule that would make
    // every card after it a formality.
    expect(render(resolve())).not.toContain('Always allow');
  });

  it('names the kind when the blocker is about no task of this project', () => {
    // A provider's blocker has no task to name. The line above the sentence says what kind of wait
    // it is instead, rather than disappearing and leaving the sentence to arrive from nowhere.
    const html = render(
      resolve({
        input: {
          blocker: { kind: 'PROVIDER_UNAVAILABLE', requiredAction: 'claude 的额度用完了。' },
        },
      }),
    );

    expect(html).toContain('PROVIDER_UNAVAILABLE');
    expect(html).not.toContain('About ');
  });

  it('says what is being left alone when it is declined', () => {
    expect(decliningPrefix('orbit_blocker_resolve')).toBe('Leaving this open: ');
  });
});

describe('merge check change approval', () => {
  const change = (over: Record<string, unknown> = {}): ApprovalInfo =>
    ({
      id: 'mc1',
      toolName: 'orbit_project_update_integration',
      input: {
        projectId: 'p1',
        projectTitle: 'Checkout rewrite',
        currentMergeCheckCommand: 'npm run lint',
        currentMergeCheckTimeoutSeconds: 600,
        mergeCheckCommand: 'npm test',
        ...(over.input as object),
      },
      ...over,
    }) as ApprovalInfo;

  it('shows the check as it stands beside the check being asked for', () => {
    const html = render(change());

    expect(html).toContain('Change project integration settings?');
    // Both commands, because their difference is the whole decision. The CURRENT one is the fact
    // the agent's proposal is checked against, so a card with only the new command would be asking
    // the owner to take the agent's word for what is being replaced.
    expect(html).toContain('npm run lint');
    expect(html).toContain('npm test');
    expect(html).toContain('Confirm');
    expect(html).toContain('Chat about this');
    expect(html).not.toContain('orbit_project_update_integration');
  });

  it('says in words when the check is being removed', () => {
    // An empty line under "after" reads as a card that failed to load rather than as "no check".
    const html = render(change({ input: { mergeCheckCommand: null } }));

    expect(html).toContain('no check configured');
  });

  it('shows the effective budget before and after the proposal', () => {
    // Absent means "leave the budget as it is", which is not the same as "no budget" — a card that
    // printed a zero would be describing a write nobody proposed.
    expect(render(change())).not.toContain('killed after');
    expect(render(change({
      input: { mergeCheckCommand: 'npm test', mergeCheckTimeoutSeconds: 900 },
    }))).toContain('900 seconds');
  });

  it('shows two check columns and preserves omitted values without dead timeout inheritance hints', () => {
    const html = render(change({ input: {
      currentLandingCheckCommand: '  make fast  ', currentLandingCheckTimeoutSeconds: 300,
      currentMergeCheckCommand: 'make all', currentMergeCheckTimeoutSeconds: 900,
      landingCheckTimeoutSeconds: null,
    } }));
    expect(html).toContain('landing-check-confirmation');
    expect(html.indexOf('<h4>Landing check')).toBeLessThan(html.indexOf('<h4>Merge check'));
    expect(html.match(/  make fast  /g)).toHaveLength(2);
    expect(html.match(/make all/g)).toHaveLength(2);
    expect(html).toContain('300 seconds');
    expect(html).not.toContain('Uses merge check timeout');
    expect(html).not.toContain('Timeout (seconds)');
    expect(html).toContain('Applies to the next claimed landing job.');
  });

  it('offers no standing yes', () => {
    // Every one of these is a different change to a different project, and "always allow" would
    // turn the owner's answer to this one into a permission for the next.
    expect(render(change())).not.toContain('Always allow');
  });

  it('says what is being left alone when it is declined', () => {
    expect(decliningPrefix('orbit_project_update_integration'))
      .toBe('Leaving the check as it is: ');
  });
});

describe('batch create approval', () => {
  it('leads with how many actually start, not how many are written', () => {
    // Fifty tasks that wait on each other cost two runs; fifty independent ones cost fifty. The
    // titles look identical either way, which is the whole reason the counts come first.
    const html = render(batchApproval({ taskCount: 50, startingNow: 2, blocked: 48 }));

    expect(html).toContain('2 start running within the minute');
    expect(html).toContain('48 wait on a prerequisite');
    expect(html).toContain('create 50 tasks?');
  });

  it('says a root needs a manual start instead of promising it will run', () => {
    // The bug the real approval flow caught: the card claimed a task would start within the
    // minute, and it never did. Auto-run triggers on a prerequisite finishing, so a task with
    // none is never picked up — and every root of a fresh DAG is exactly that.
    const html = render(batchApproval({ taskCount: 50, startingNow: 0, needsManualStart: 50 }));

    expect(html).toContain('50 need a manual start');
    expect(html).toContain('0 start running within the minute');
  });

  it('separates tasks that cannot run from tasks that are merely waiting', () => {
    // Nothing finishing will release these — they sit until a person assigns them, and a batch
    // that is silently all of them did nothing at all.
    const html = render(batchApproval({ taskCount: 3, startingNow: 0, blocked: 0, notDispatchable: 3 }));

    expect(html).toContain('cannot run');
    expect(html).not.toContain('wait on a prerequisite');
  });

  it('shows a window of titles and counts the rest', () => {
    const html = render(
      batchApproval({
        taskCount: 40,
        startingNow: 1,
        tasks: [{ title: '[W 001/250] → WARC', dependsOnRefs: ['s0'] }],
        titlesTruncated: 39,
      }),
    );

    expect(html).toContain('[W 001/250] → WARC');
    expect(html).toContain('waits on 1');
    expect(html).toContain('+39 more');
  });

  it('names the shape the batch will have', () => {
    const html = render(
      batchApproval({
        taskCount: 3,
        startingNow: 0,
        needsManualStart: 1,
        blocked: 2,
        tasks: [
          { title: 'root', ref: 'r' },
          { title: 'left', ref: 'l', dependsOnRefs: ['r'] },
          { title: 'right', ref: 'x', dependsOnRefs: ['r'] },
        ],
      }),
    );

    expect(html).toContain('2 in parallel after 1');
  });

  it('draws none of its own picture: the titles stand until the canvas resolves', () => {
    // Unrelated tasks have no structure; a row of disconnected boxes is a worse list than a list.
    // The picture itself is the project page's canvas, and a server render never resolves the
    // `lazy()` import that reaches it — so what is on the card here is the list it hands over.
    const html = render(
      batchApproval({ taskCount: 2, startingNow: 0, tasks: [{ title: 'a' }, { title: 'b' }] }),
    );

    expect(html).not.toContain('<svg');
    expect(html).toContain('2 independent tasks');
    expect(html).toContain('a</span>');
  });

  // The picture is fetched behind a `lazy()` boundary and is React Flow, so it only appears in a
  // real DOM — the rest of this file renders through `react-dom/server`, which never resolves a
  // `lazy()` import at all.
  describe('the batch card\'s picture', () => {
    let mounted: Root | null = null;
    let host: HTMLDivElement | null = null;
    let width: ReturnType<typeof vi.spyOn> | null = null;

    beforeEach(() => {
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
      vi.stubGlobal('ResizeObserver', class {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
      });
      // jsdom lays nothing out: a card's width in the conversation is the test's to give.
      width = vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(600);
      host = document.createElement('div');
      document.body.append(host);
      mounted = createRoot(host);
    });

    afterEach(async () => {
      const root = mounted;
      mounted = null;
      if (root) await act(async () => root.unmount());
      width?.mockRestore();
      host?.remove();
      host = null;
      vi.unstubAllGlobals();
    });

    const fanOut = (): ApprovalInfo =>
      batchApproval({
        taskCount: 3,
        startingNow: 0,
        needsManualStart: 1,
        blocked: 2,
        tasks: [
          { title: 'root', ref: 'r' },
          { title: 'left', ref: 'l', dependsOnRefs: ['r'] },
          { title: 'right', ref: 'x', dependsOnRefs: ['r'] },
        ],
      });

    it('does not reach for the canvas for a card that draws no plan', async () => {
      // The plan canvas is React Flow and dagre, behind a `lazy()` boundary: a card that is not a
      // batch — here a restructure — must not be what fetches it.
      await act(async () => {
        mounted!.render(<ApprovalPanel approval={dagApproval()} onDecide={() => {}} />);
      });

      expect(canvas.imported, 'a card with no plan to draw loaded the project canvas').toBe(false);
    });

    it('draws the plan on the project page\'s own canvas, marked what the batch will be', async () => {
      await act(async () => {
        mounted!.render(<ApprovalPanel approval={fanOut()} onDecide={() => {}} />);
      });
      // Waited out in act slices, not one act: the picture arrives through a `lazy()` import that
      // resolves on its own schedule, and React queues every render scheduled inside an in-flight
      // act callback until that callback settles. In slices the card can draw inside the wait.
      // A deadline, not a count of slices: under a loaded merge check (`--maxWorkers=2`, load ~30)
      // the import alone outlasts 200 ms. `vi.waitFor` would be one act around the whole wait.
      const deadline = Date.now() + 8_000;
      while (!host!.querySelector('[data-testid="project-canvas"]') && Date.now() < deadline) {
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 20));
        });
      }
      expect(host!.querySelector('[data-testid="project-canvas"]')).not.toBeNull();
      expect(canvas.marks.map((mark) => `${mark.title}:${mark.workState}`)).toEqual([
        'root:READY',
        'left:BLOCKED',
        'right:BLOCKED',
      ]);
      // The picture replaces the list: the titles are what it hands over, not what it draws twice.
      expect(host!.querySelector('.dag-approval-ops')).toBeNull();
    });
  });

  it('offers no "always allow" — a standing yes to creating tasks is a blank cheque', () => {
    const html = render(batchApproval({ taskCount: 2, startingNow: 2 }));

    expect(html).not.toContain('Always allow');
    // The count it is agreeing to, the way the native card says it.
    expect(html).toContain('Create 2 tasks');
    // Not creating them is not a verdict typed into the void: it is the question card's own
    // control, and the reason rides back with it (`decliningPrefix`).
    expect(html).toContain('Chat about this');
    expect(html).not.toContain('Create nothing');
  });
});

describe('DAG change approval', () => {
  it('leads with the consequence, which is the part the ops do not show', () => {
    // "remove 1 edge" is unremarkable until you know it releases 40 tasks, and the sweep starts
    // those within the minute. That number is the whole reason this is an approval.
    const html = render(dagApproval());

    expect(html).toContain('40 tasks become runnable');
    expect(html).toContain('start on the next sweep');
  });

  it('names the list being restructured in the question itself', () => {
    expect(render(dagApproval())).toContain('FineWeb CC-MAIN-2025-26');
  });

  it("shows the proposer's reason, since the edges alone cannot be judged", () => {
    expect(render(dagApproval())).toContain('把 WARC 转换拆开并行跑');
  });

  it('describes each edge in task titles, never ids', () => {
    const html = render(dagApproval());

    expect(html).toContain('[W 009/250] 000_00008.parquet → WARC');
    expect(html).toContain('no longer waits on');
    expect(html).toContain('[D] 全局去重');
    expect(html).not.toContain('orbit_dag_change');
  });

  it('marks an op that would change nothing', () => {
    expect(render(dagApproval())).toContain('already so');
  });

  it('offers no "always allow" — there is no repeatable form of this', () => {
    // Every batch releases a different set of tasks; a standing rule would be a blank cheque.
    const html = render(dagApproval());

    expect(html).not.toContain('Always allow');
    expect(html).toContain('Apply changes');
    expect(html).toContain('Chat about this');
    expect(html).not.toContain('Leave the graph alone');
  });

  it('conjugates the singular case', () => {
    const html = render(
      dagApproval({
        input: { preview: { listTitle: 'X', ops: [], changes: [], becomingRunnable: 0, becomingBlocked: 1 } },
      }),
    );

    expect(html).toContain('1 task stops being runnable');
  });

  it('drops the edge caption when there are no edges to caption', () => {
    const html = render(
      dagApproval({
        input: { preview: { listTitle: 'X', ops: [], changes: [], becomingRunnable: 0, becomingBlocked: 0 } },
      }),
    );

    expect(html).not.toContain('Edges written');
  });

  it('does not call a task freed of its last prerequisite runnable', () => {
    // BLOCKED -> NONE reads like a release and is not one: nothing is left to trigger it.
    const html = render(
      dagApproval({
        input: {
          preview: { listTitle: 'X', ops: [], changes: [], becomingRunnable: 0, becomingManual: 3, becomingBlocked: 0 },
        },
      }),
    );

    expect(html).toContain('3 stop waiting, but now need a manual start');
    expect(html).not.toContain('become runnable');
  });

  it('says so plainly when a restructure moves no task', () => {
    const html = render(
      dagApproval({
        input: {
          preview: { listTitle: 'X', ops: [], changes: [], becomingRunnable: 0, becomingBlocked: 0 },
        },
      }),
    );

    expect(html).toContain('No task changes state');
  });

  it('renders an ordinary tool approval as the call itself', () => {
    const html = renderToStaticMarkup(
      <ApprovalPanel
        approval={{ id: 'b1', toolName: 'Bash', input: { command: 'ls -la' } } as ApprovalInfo}
        onDecide={() => {}}
      />,
    );

    expect(html).toContain('Run a command?');
    expect(html).toContain('approval-tool-chip');
    expect(html).toContain('ls -la');
  });

  it('keeps Always allow single-line and lists remembered rules in the footer scope row', () => {
    const command =
      'W=/tmp/orbit-release-0.2.2-beta.4 && git fetch origin --tags && git worktree add --detach "$W" origin/main && cd "$W" && .agents/skills/release/scripts/release.sh 0.2.2-beta.4 && git worktree remove --force "$W"';
    const html = renderToStaticMarkup(
      <ApprovalPanel
        approval={{ id: 'b2', toolName: 'Bash', input: { command } } as ApprovalInfo}
        onDecide={() => {}}
      />,
    );
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const card = doc.querySelector('.approval-card.is-tool-call');
    expect(card, 'plain tool card should carry is-tool-call').not.toBeNull();

    const actionButtons = [...card!.querySelectorAll('.approval-actions button')];
    expect(actionButtons.map((b) => b.textContent?.trim())).toEqual(['Approve', 'Always allow', 'Reject']);
    // No rule chips stuffed inside the button itself, so long paths cannot blow up the action row or clip Reject.
    expect(card!.querySelector('.approval-actions .approval-rule')).toBeNull();

    const scope = card!.querySelector('.approval-remember-scope');
    expect(scope).not.toBeNull();
    expect([...scope!.querySelectorAll('.approval-rule')].map((el) => el.textContent)).toEqual([
      'git fetch',
      'git worktree',
      'cd',
      '.agents/skills/release/scripts/release.sh',
    ]);
  });

  it('collapses remembered rules past six into a +N more pill', () => {
    const command =
      'git fetch origin && git status && git diff && npm ci && npm run build && npm test && git push origin HEAD';
    const html = renderToStaticMarkup(
      <ApprovalPanel
        approval={{ id: 'b3', toolName: 'Bash', input: { command } } as ApprovalInfo}
        onDecide={() => {}}
      />,
    );
    const doc = new DOMParser().parseFromString(html, 'text/html');
    expect(doc.querySelectorAll('.approval-remember-scope .approval-rule')).toHaveLength(6);
    expect(doc.querySelector('.approval-remember-scope .approval-rule-more')?.textContent).toBe('+1 more');
  });

  it('omits the remember scope row when rememberable is false', () => {
    const html = renderToStaticMarkup(
      <ApprovalPanel
        approval={{ id: 'b4', toolName: 'Bash', input: { command: 'npm test' } } as ApprovalInfo}
        onDecide={() => {}}
        rememberable={false}
      />,
    );
    expect(html).not.toContain('approval-remember-scope');
    expect(html).not.toContain('Always allow');
  });
});

/**
 * One waiting completion decision, one entry: a census over the session page as it is composed.
 *
 * The page puts a completion decision in front of a reader in one place — Orbit's evidence card,
 * drawn from the pending read (`EvidenceDecisionCard.tsx`). The second entry used to come from
 * this file: an `AskUserQuestion` offering `Confirm completion` / `Send back` whose text named a
 * waiting row was taken for that decision and drawn with the same verdicts, and two entries for
 * one question raced on 2026-09-09. So this mounts the real `WorkspaceView` for a coordinator
 * conversation with one row waiting AND such a question pending, and counts what is on screen
 * rather than asking whether some function recognises something: the verdicts appear once, on the
 * evidence card, and the question is the ordinary form every question is.
 *
 * It has to be the real page. A card rendered on its own is handed only what a test passes it, so
 * it cannot see a page that hands the question the pending read again.
 */
describe('one waiting completion decision on the session page', () => {
  const RUNNER_ID = '0195c0de-0000-7000-8000-000000000041';
  const WORKSPACE_ID = encodeId('0195c0de-0000-7000-8000-000000000042');
  const SESSION_ID = encodeId('0195c0de-0000-7000-8000-000000000043');
  const PROJECT_ID = encodeId('0195c0de-0000-7000-8000-000000000044');

  const RUNNER = {
    id: RUNNER_ID,
    name: 'mac-01',
    online: true,
    maxConcurrent: 2,
    activeSessions: 1,
    engines: [{ engine: 'claude', installed: true, auth: 'yes' }],
  } satisfies Runner;

  /** The project's coordinator conversation, mid-turn, so the question below is still live. */
  const COORDINATOR = {
    id: SESSION_ID,
    workspaceId: WORKSPACE_ID,
    runnerId: RUNNER_ID,
    projectId: PROJECT_ID,
    title: 'coordinating the evidence card',
    status: 'RUNNING',
    runStatus: 'RUNNING',
    runState: 'RUNNING',
    engineTurnActive: true,
    provider: 'claude',
    createdAt: '2026-09-10T13:00:00Z',
    updatedAt: '2026-09-10T13:27:00Z',
  };

  /** The one row waiting, as the pending read publishes it to that conversation. */
  const WAITING: PendingDecisionRow = {
    taskId: encodeId('0195c0de-0000-7000-8000-000000000045'),
    title: '拆掉裁决卡特例',
    projectId: PROJECT_ID,
    criterion: { key: '7UuR4yLsKJnDBlj2lNSv7G', text: '同一条待决证据在 Web 上只有一个可操作的裁决入口' },
    evidenceRevision: '3',
    ageSeconds: 10 * 60,
    claim: '待决栏指向系统卡，问题卡不再被当成裁决卡。',
    gaps: [],
    citations: [],
    decidability: { decidable: true, refusal: null, requiredAction: null },
    independence: { independent: true, disqualification: null, requiredAction: null },
  };

  const QUEUE: PendingDecisionQueue = {
    decidingSessionId: SESSION_ID,
    count: 1,
    oldestAgeSeconds: WAITING.ageSeconds,
    pending: [WAITING],
    waitingOnYou: [],
  };

  /**
   * A pending question about that same row, worded the way the coordinator's ask was: the two
   * answers, and the task and revision in its text. Everything a page would need to take it for
   * the decision is in it, which is what makes it the fixture.
   */
  const LOOKALIKE = {
    id: 'approval-lookalike',
    sessionId: SESSION_ID,
    toolName: 'AskUserQuestion',
    status: 'PENDING',
    createdAt: '2026-09-10T13:26:00Z',
    input: {
      questions: [{
        question:
          `${WAITING.claim}\n\n${WAITING.title} — task ${WAITING.taskId}, evidence rev ${WAITING.evidenceRevision}`,
        header: 'Completion',
        options: [
          { label: 'Confirm completion', description: 'This evidence settles the criterion it quotes.' },
          { label: 'Send back', description: 'It does not settle it.' },
        ],
        multiSelect: false,
      }],
    },
  } as ApprovalInfo;

  // The evidence card's two actions, as they are worded on it: the verdict, and the control that
  // hands the reason to the composer (`OWNER_SEND_BACK_ACTION`, which the confirmation, question,
  // settlement and create/restructure cards carry too). `DECISION_SEND_BACK_ACTION` is what the
  // RECORD calls an answer already given — it is on the receipts, not on a button.
  const VERDICTS = [DECISION_CONFIRM_ACTION, OWNER_SEND_BACK_ACTION];

  class FakeEventSource {
    onmessage: ((e: { data: string }) => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(readonly url: string) {}
    close() {}
  }

  const unstubbed: string[] = [];
  const scrolled: Element[] = [];
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;
  let client: QueryClient | null = null;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    unstubbed.length = 0;
    scrolled.length = 0;
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
    vi.stubGlobal('EventSource', FakeEventSource);
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: false, media: query, onchange: null,
      addListener: () => {}, removeListener: () => {},
      addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
    }));
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: () => {} });
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value(this: Element) {
        scrolled.push(this);
      },
    });
    apiMock.mockReset();
    seedMock.mockReset();
    seedMock.mockImplementation(async () => ({ events: [], hasMore: false }));
    // Already pending when the page opens, as after a refresh or a deep link.
    approvalsMock.mockReset();
    approvalsMock.mockImplementation(async (sessionId: string) => (sessionId === SESSION_ID ? [LOOKALIKE] : []));
    apiMock.mockImplementation((path: string) => {
      const reply = (value: unknown) => Promise.resolve(value) as Promise<never>;
      if (path === '/users/me') {
        return reply({ id: 'user-1', email: 'reader@example.com', name: 'Reader', createdAt: '2026-01-01T00:00:00Z', preferences: {} });
      }
      if (path === '/workspaces') {
        return reply([{ id: WORKSPACE_ID, name: 'orbit', runnerId: RUNNER_ID, createdAt: '2026-01-01T00:00:00Z', lastProvider: 'claude' }]);
      }
      if (path.startsWith(`/sessions/${SESSION_ID}`)) {
        if (path.includes('/events/page')) return reply({ events: [], hasMore: false });
        if (path.includes('/turns')) return reply([]);
        if (path.includes('/background')) return reply([]);
        if (path.includes('/created-tasks')) return reply({ total: 0, running: 0, failed: 0, done: 0, items: [], projects: [] });
        if (path.includes('/diff')) return reply({ files: [] });
        return reply(COORDINATOR);
      }
      if (path.startsWith('/sessions')) return reply([COORDINATOR]);
      if (path.startsWith('/tasks/evidence-decisions/pending')) return reply(QUEUE);
      // The open items the coordinator question card reads (§5.2). Empty: no question is open in
      // this case, so the card draws nothing and what is asserted here is the evidence card beside
      // it — an unstubbed read would fail the census rather than the assertion.
      // No cross-project request is waiting on this project: the crossing card reads this door.
      if (path === `/projects/${PROJECT_ID}/handoffs`) return reply([]);
      if (path === `/projects/${PROJECT_ID}/open-items`) {
        return reply({ needsYou: [], withCoordinator: [] });
      }
      if (path === `/projects/${PROJECT_ID}/landings?state=active`) {
        return reply({ projectId: PROJECT_ID, landingPolicy: null, candidates: [] });
      }
      // Nothing is waiting to be merged into main either: the promotion card reads this door
      // wherever a conversation coordinates a project, and null is the ordinary answer —
      // no candidate, no card (contract §3.6).
      if (path === `/projects/${PROJECT_ID}/promotions/current`) {
        return reply(null);
      }
      // Nor has it merged anything, so the conversation draws no record of a merge: the cards on
      // this page are the ones this file is about (contract §3.6's `merged`).
      if (path === `/projects/${PROJECT_ID}/promotions/merged`) {
        return reply([]);
      }
      if (path.startsWith(`/projects/${PROJECT_ID}/acceptance/criteria-decisions/pending`)) {
        return reply({ readAt: '2026-09-10T13:27:00Z', projectId: PROJECT_ID, count: 0, oldestAgeSeconds: null, decidableCount: 0, pending: [] });
      }
      // The settlement card's two reads, which a coordinator conversation makes too: a project that
      // states no criteria, so that card stays off this page.
      if (path === `/projects/${PROJECT_ID}/acceptance/confirmation`) {
        return reply({ state: 'UNCONFIRMED', confirmed: false, currentVersion: { digest: 'a'.repeat(64), material: [] }, confirmation: null });
      }
      if (path === `/projects/${PROJECT_ID}`) return reply({ id: PROJECT_ID, acceptanceCriteriaItems: [] });
      if (path.startsWith('/tasks/page')) return reply({ items: [], nextCursor: null });
      if (path.startsWith('/tasks')) return reply({ items: [], total: 0, counts: {} });
      if (path === '/auth/capabilities') return reply({ managedRunners: { enabled: false }, documents: { enabled: true } });
      if (path === '/providers' || path === '/providers/pools' || path === '/providers/shared-pools' || path === '/session-tags' || path === '/session-folders' || path === '/task-lists' || path === '/runners' || path === '/watches' || path === '/watches?state=ACTIVE' || path === '/watches?state=PAUSED' || path === '/watches?needsAttention=true' || path === '/watches?following=true' || path === '/wiki/spaces') return reply([]);
      if (path.startsWith('/owner-requests')) return reply({ requests: [] });
      // The managed-runner gate reads what the server offers: none here.
      if (path === '/auth/capabilities') return reply({ managedRunners: { enabled: false } });
      unstubbed.push(path);
      return reply([]);
    });
  });

  afterEach(async () => {
    const mountedRoot = root;
    const mountedClient = client;
    const node = container;
    root = null;
    client = null;
    container = null;
    try {
      if (mountedRoot) await act(async () => mountedRoot.unmount());
    } finally {
      if (mountedClient) {
        await mountedClient.cancelQueries();
        mountedClient.clear();
      }
      node?.remove();
      delete (HTMLElement.prototype as { scrollTo?: unknown }).scrollTo;
      delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
      vi.unstubAllGlobals();
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
    }
  });

  const waitForUi = async (assertion: () => void): Promise<void> => {
    // The act environment is off while the window is waited out, as RTL's own asyncWrapper
    // does it: React queues every render scheduled inside an in-flight act callback and flushes
    // none of them until that callback settles, so a page that answers inside the window can
    // never draw what the window exists to see — the wait times out with the data already in
    // the cache (workstation-gpu: e85b63ee9's second full run; the merge check reds here).
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const previous = env.IS_REACT_ACT_ENVIRONMENT;
    env.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      await vi.waitFor(assertion, { timeout: 8_000, interval: 20 });
    } finally {
      env.IS_REACT_ACT_ENVIRONMENT = previous;
    }
    // And one act to close the window: the last commit the wait saw leaves its passive effects
    // scheduled, and what they carry — React Query's mutation options among it — is what the
    // test's next press runs on. The old act-wrapped wait flushed them on its way out; this
    // keeps that, without the freeze that made the wait itself blind.
    await act(async () => {});
  };

  /** The question cards on the page — every approval card that is not one of Orbit's own. */
  const questionCards = (scope: HTMLElement): HTMLElement[] =>
    [...scope.querySelectorAll<HTMLElement>('.approval-card')].filter(
      (card) => !card.matches('.evidence-decision, .criteria-decision'),
    );

  /** The words ON a button. A card that holds the keyboard draws its key inside the button it
   *  presses (`CardHotkey.ts`), as a span of its own: what the control does is the label, and what
   *  presses it is not. */
  const labelOf = (button: HTMLButtonElement): string => {
    const hint = button.querySelector<HTMLElement>('.approval-kbd');
    const text = button.textContent ?? '';
    return (hint?.textContent ? text.replace(hint.textContent, '') : text).trim();
  };

  /** Every control in scope labelled with one of the two verdicts, in document order. */
  const verdictControls = (scope: HTMLElement): string[] =>
    [...scope.querySelectorAll('button')]
      .map((button) => labelOf(button))
      .filter((label) => VERDICTS.includes(label));

  async function sessionPage(): Promise<HTMLDivElement> {
    const nextClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
    });
    const nextContainer = document.createElement('div');
    const nextRoot = createRoot(nextContainer);
    client = nextClient;
    container = nextContainer;
    root = nextRoot;
    document.body.appendChild(nextContainer);
    await act(async () => {
      nextRoot.render(
        <QueryClientProvider client={nextClient}>
          <MemoryRouter initialEntries={[`/sessions/${SESSION_ID}`]}>
            <WorkspaceView runner={RUNNER} />
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });
    // Both entries a reader could meet: the evidence card, drawn once the session row names its
    // project and the read is back, and the question, fetched behind the session-switch debounce.
    // Held until both are there, so nothing below is a census of a page still loading.
    await waitForUi(() => {
      expect(nextContainer.querySelector('.evidence-decision'), 'the evidence card was not drawn').not.toBeNull();
      expect(questionCards(nextContainer), 'the pending question never reached the page').toHaveLength(1);
    });
    expect([...new Set(unstubbed)], 'every endpoint the page reads is stubbed').toEqual([]);
    return nextContainer;
  }

  it('puts one set of verdicts on the page, and it is the evidence card’s', async () => {
    const page = await sessionPage();
    const card = page.querySelector<HTMLElement>('.evidence-decision')!;

    // A census, not a search: every verdict control on the whole page, wherever it came from.
    expect(verdictControls(page), 'verdict controls on the session page').toEqual(VERDICTS);
    // All of them on the card drawn for the waiting row, and pressable there.
    expect(card.getAttribute('data-decision-row')).toBe(decisionRowKey(WAITING));
    expect(verdictControls(card)).toEqual(VERDICTS);
    for (const button of card.querySelectorAll<HTMLButtonElement>('button.card-action')) {
      expect(button.disabled, `${button.textContent} is on the card but cannot be pressed`).toBe(false);
    }
  });

  it('draws the question that reads like the verdict as the ordinary question form', async () => {
    const page = await sessionPage();
    const [question] = questionCards(page);

    // What every question gets: its own options as picks, a field to type an answer, and Submit.
    expect(
      [...question.querySelectorAll('.chat-q-opt-btn .chat-q-opt-label')].map((label) => label.textContent),
    ).toEqual(['Confirm completion', 'Send back']);
    expect(question.querySelector('input.chat-q-custom'), 'the typed-answer field is missing').not.toBeNull();
    expect([...question.querySelectorAll('button')].map((button) => button.textContent)).toContain('Submit');
    // And nothing of the decision: not its card, no handle for the rail, none of its verdicts.
    expect(question.classList.contains('decision-ask'), 'the question is drawn as a decision card').toBe(false);
    expect(question.querySelector('[data-decision-row]'), 'the question publishes a handle for the rail').toBeNull();
    expect(verdictControls(question)).toEqual([]);
  });

  it('points the pinned strip’s line at the evidence card', async () => {
    const page = await sessionPage();
    const lines = [...page.querySelectorAll<HTMLButtonElement>('.decision-strip-line')];
    expect(lines, 'the waiting row is not a line on this page').toHaveLength(1);

    scrolled.length = 0;
    await act(async () => {
      lines[0].click();
    });
    expect(scrolled).toEqual([page.querySelector('.evidence-decision')]);
  });
});

// The card's content/decision contract is tested inline; real dialogs are covered in ReviewCard.test.tsx.
vi.mock('./ReviewCard', () => import('../test/inlineReviewCard'));

it('shows and remembers the complete command for a check-only scheduled approval', () => {
  const command = `python3 -c "print(open('watched.txt').read())"`;
  const approval = { id: 'exact-card', toolName: 'Bash', input: { command, orbitScheduleCheckOnly: true }, status: 'PENDING' } as ApprovalInfo;
  expect(rememberRulesFor(approval)).toEqual([{ toolName: 'Bash', ruleContent: command }]);
  expect(render(approval)).toContain('print(open(&#x27;watched.txt&#x27;).read())');
  // An ordinary card remembers prefixes, and none for an interpreter: python3:* would cover every script.
  expect(rememberRulesFor({ ...approval, input: { command: 'psql -c "select 1" db' } })).toEqual([{ toolName: 'Bash', ruleContent: 'psql:*' }]);
  expect(rememberRulesFor({ ...approval, input: { command } })).toEqual([]);
});
