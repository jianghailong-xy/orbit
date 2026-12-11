// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectStartedCard as Started } from '@orbit/shared';
import type { RecordedStandardSetConfirmation } from '../lib/acceptanceConfirmation';
import { acceptedUserTurnEvent } from '../lib/acceptedUserTurn';
import { encodeId } from '../lib/idCodec';
import { RUN_SETTING_DIFFERS } from '../lib/projectStart';
import { startConfirmationHandedOver } from '../lib/projectStarted';
import { StartConfirmationCtx } from './ProjectStartedCard';
import { Transcript, type RunEvent } from './Transcript';
import { queuedTurnFromActiveSnapshot } from './WorkspaceView';

/**
 * The message telling a coordinator its project was started is drawn from the payload the control
 * plane recorded beside the turn — NOT from the words the coordinator was sent.
 *
 * The words are for the agent (tool names, ids, `autoRunWhenReady`) and fill a phone screen as a
 * bubble the reader seems to have typed. What holds this in place is the pair, as for the exception
 * item's card: with the payload the card is drawn and the words fold behind it; without one — the
 * same words, the same session — the turn is the bubble it always was.
 */

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

/** What project-started.ts sends, abridged — it is the agent's reading, not this file's subject. */
const TOLD = [
  'From Orbit · project started',
  '',
  'The account owner confirmed the 8 acceptance criteria of project “Codex 多账户：一台机器上登录多个 Codex” '
    + '(34Tcl0kralZrY8opuLJU4) and started it at 2026-09-23T05:06:07.072Z.',
  '',
  '8 of its open tasks are set to be started by hand (autoRunWhenReady=false), so nothing starts them '
    + 'unless you do:',
  '- runner：Codex 账户槽（解析、创建、列举） (34TcwNENwb4zkIbdpLF5S)',
].join('\n');

const TITLES = [
  'runner：Codex 账户槽（解析、创建、列举）',
  'runner + apiserver：登录中继按槽落地',
  'runner / shared / web：按账户上报状态，页面每账户一行',
  'runner + web：配额按账户归属',
  'web：单账户零回归守卫',
  'web：同一个账户被签进两个槽时说得出来',
  'apiserver + web + runner：工作区选账户，派活注入 CODEX_HOME',
  'apiserver：签入预检按这次会话真正要用的槽判断',
];

const CARD: Started = {
  by: 'CONFIRMATION',
  projectId: '01a0cca0-aeaa-7618-bd5a-caccc089108c',
  projectTitle: 'Codex 多账户：一台机器上登录多个 Codex',
  criteriaCount: 8,
  held: TITLES.map((title, index) => ({
    id: `01a0cca7-84ec-75cf-9b65-b94a4ce3bf7${index}`,
    title,
  })),
  heldCount: 8,
};

/** A `user` event as ingest stores one: the echo, and the payload when there was one. */
function told(card?: unknown, text = TOLD): RunEvent {
  return {
    seq: 7,
    type: 'user',
    turnId: 'turn-started',
    ts: '2026-09-23T05:06:08.000Z',
    payload: card ? { text, projectStarted: card } : { text },
  };
}

async function mount(
  events: RunEvent[],
  startConfirmation: { projectId: string; confirmation: RecordedStandardSetConfirmation } | null = null,
) {
  await act(async () => {
    root.render(
      <MemoryRouter>
        <StartConfirmationCtx.Provider value={startConfirmation}>
          <Transcript events={events} />
        </StartConfirmationCtx.Provider>
      </MemoryRouter>,
    );
  });
}

const card = (): Element | null => container.querySelector('.psc');
const listed = (): string[] =>
  [...card()!.querySelectorAll('.psc-tasks li')].map((li) => li.textContent ?? '');

describe('a project start told to the coordinator', () => {
  it('draws the start as a card: how, which project, and the tasks that wait on the coordinator', async () => {
    await mount([told(CARD)]);

    const el = card();
    expect(el, `no card was drawn:\n${container.innerHTML}`).not.toBeNull();
    expect(el!.querySelector('.psc-head')?.textContent).toContain('Project started');
    expect(el!.querySelector('.psc-kind')?.textContent).toBe('Criteria confirmed');
    expect(el!.querySelector('.psc-title')?.textContent).toBe(CARD.projectTitle);
    expect(el!.querySelector('.psc-lead')?.textContent)
      .toBe('8 tasks are set to start by hand, so they wait for the coordinator:');
    // Three of them, each a way into its task.
    expect(listed()).toEqual(TITLES.slice(0, 3));
    const hrefs = [...el!.querySelectorAll('.psc-tasks a')].map((a) => a.getAttribute('href'));
    expect(hrefs).toHaveLength(3);
    expect(hrefs.every((href) => href?.startsWith('/tasks/'))).toBe(true);
    expect(el!.querySelector('.psc-meta')?.textContent)
      .toContain('Started by you, confirming 8 criteria · a notification, not an interruption');
    // The words the agent read are one disclosure away, verbatim — and not a bubble in the reader's name.
    expect(el!.querySelector('details.psc-raw summary')?.textContent).toBe('What the coordinator was told');
    expect(el!.querySelector('details.psc-raw pre')?.textContent).toBe(TOLD);
    expect(container.querySelector('.chat-user')).toBeNull();
    expect(el!.hasAttribute('data-orbit-round'), 'Orbit opened this round: the sticky bar hides over it').toBe(true);
  });

  // The negative control: the same conversation and the same words, with nothing recorded beside them.
  it('leaves a message with no payload as the bubble it always was', async () => {
    await mount([told(undefined)]);
    expect(card()).toBeNull();
    expect(container.querySelector('.chat-user .md')?.textContent).toContain('From Orbit · project started');
  });

  it('draws a payload that is not a card as the bubble too, never as half a card', async () => {
    for (const bad of [
      { ...CARD, by: 'SOMETHING_ELSE' },
      { ...CARD, projectId: '' },
      { ...CARD, projectTitle: 42 },
      'project started',
    ]) {
      await act(async () => {
        root.unmount();
      });
      root = createRoot(container);
      await mount([told(bad)]);
      expect(card(), `drew a card from ${JSON.stringify(bad)}`).toBeNull();
      expect(container.querySelector('.chat-user')).not.toBeNull();
    }
  });

  /**
   * What the start left the project running with, under the title — and which of it is not what
   * the coordinator suggested, marked where it stands, so the coordinator reading its own
   * conversation sees what it did not ask for.
   */
  it('carries the settings the start left, and marks the ones that differ from the suggestion', async () => {
    // Every project is Automatic: the record carries no `automatic`, and the card is drawn all the same.
    await mount([told({
      ...CARD,
      settings: {
        line: 'PROJECT_BRANCH',
        projectBranchName: 'refs/heads/project/34WvwUS8YMXfOfWbMqVuu',
        maxConcurrentTasks: 3,
        mergeCheckCommand: null,
      },
      differsFromRequest: ['line', 'mergeCheckCommand'],
    })]);
    const settings = card()!.querySelector('.psc-settings');
    expect(settings, 'the card drew no settings line').not.toBeNull();
    expect(settings!.textContent?.split(` (${RUN_SETTING_DIFFERS})`).join(''))
      .toBe('project/34Wvw… · 3 tasks at a time · no merge check');
    const changed = [...settings!.querySelectorAll('.run-settings-changed')].map((part) =>
      part.textContent?.replace(` (${RUN_SETTING_DIFFERS})`, ''));
    expect(changed).toEqual(['project/34Wvw…', 'no merge check']);
    // Right under the title, above the tasks that wait on the coordinator.
    expect(card()!.querySelector('.psc-title')?.nextElementSibling).toBe(settings);
  });

  it('says Directly into the main branch the start recorded: main as before, else the branch by name', async () => {
    // A record stored before every project was Automatic may say off, and differ there; neither is drawn.
    const direct = { line: 'MAIN', automatic: false, maxConcurrentTasks: 1, mergeCheckCommand: null };
    await mount([told({ ...CARD, settings: direct, differsFromRequest: ['automatic'] })]);
    expect(card()!.querySelector('.psc-settings')?.textContent)
      .toBe('Directly into main · 1 task at a time · no merge check');
    expect(card()!.querySelectorAll('.run-settings-changed')).toHaveLength(0);
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await mount([told({ ...CARD, settings: { ...direct, upstreamRef: 'refs/heads/master' }, differsFromRequest: [] })]);
    expect(card()!.querySelector('.psc-settings')?.textContent)
      .toBe('Directly into master · 1 task at a time · no merge check');
  });

  it('draws no settings line for a start that recorded none, nor for a malformed one', async () => {
    await mount([told(CARD)]);
    expect(card()!.querySelector('.psc-settings')).toBeNull();
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await mount([told({ ...CARD, settings: { line: 'SIDEWAYS', automatic: 'yes' }, differsFromRequest: ['line'] })]);
    expect(card(), 'a malformed settings object took the card with it').not.toBeNull();
    expect(card()!.querySelector('.psc-settings')).toBeNull();
  });

  it('names the Automatic switch as its own kind of start, confirming nothing', async () => {
    await mount([told({ ...CARD, by: 'SWITCH', criteriaCount: null })]);
    const el = card()!;
    expect(el.querySelector('.psc-head')?.textContent).toContain('Project switched on');
    expect(el.querySelector('.psc-kind')?.textContent).toBe('Automatic on');
    expect(el.querySelector('.psc-meta')?.textContent).toContain('Switched on by you');
    expect(el.querySelector('.psc-meta')?.textContent).not.toContain('confirming');
  });

  it('says so in one line when no task waits on the coordinator', async () => {
    await mount([told({ ...CARD, held: [], heldCount: 0 })]);
    expect(card()!.querySelector('.psc-lead')?.textContent).toBe('Every open task starts on its own.');
    expect(card()!.querySelector('.psc-tasks')).toBeNull();
    expect(card()!.querySelector('.psc-more')).toBeNull();
  });

  it('speaks of one waiting task in the singular', async () => {
    await mount([told({ ...CARD, held: CARD.held.slice(0, 1), heldCount: 1, criteriaCount: 1 })]);
    expect(card()!.querySelector('.psc-lead')?.textContent)
      .toBe('1 task is set to start by hand, so it waits for the coordinator:');
    expect(card()!.querySelector('.psc-meta')?.textContent).toContain('confirming 1 criterion ·');
  });

  it('folds the list past three, unfolds it, and points at the project for what it did not list', async () => {
    // Twenty-three wait; the message listed eight of them.
    await mount([told({ ...CARD, heldCount: 23 })]);

    const toggle = card()!.querySelector<HTMLButtonElement>('.psc-more')!;
    expect(toggle.textContent).toBe('Show 5 more');
    expect(card()!.querySelector('.psc-unlisted')).toBeNull();

    await act(async () => {
      toggle.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(listed()).toEqual(TITLES);
    expect(card()!.querySelector('.psc-more')?.textContent).toBe('Show fewer');
    const unlisted = card()!.querySelector('.psc-unlisted a');
    expect(unlisted?.textContent).toBe('15 more in the project ↗');
    expect(unlisted?.getAttribute('href')).toMatch(/^\/projects\//);
  });

  it('is drawn the same while it waits on the queue as once a runner echoes it', () => {
    // The queue's head is drawn from the accepted-turn placeholder, and the tail from the queue
    // snapshot: both must carry the card, or the message reads as a bubble until the echo lands.
    const placeholder = acceptedUserTurnEvent({
      key: 'k',
      source: 'activeSnapshot',
      turnId: 'turn-started',
      text: TOLD,
      acceptedAt: '2026-09-23T05:06:08.000Z',
      attachments: [],
      projectStarted: CARD,
    } as Parameters<typeof acceptedUserTurnEvent>[0], 9);
    expect((placeholder.payload as { projectStarted?: unknown }).projectStarted).toEqual(CARD);

    const queued = queuedTurnFromActiveSnapshot({
      turnId: 'turn-started',
      kind: 'message',
      content: TOLD,
      placement: 'queued',
      createdAt: '2026-09-23T05:06:08.000Z',
      projectStarted: CARD,
    } as Parameters<typeof queuedTurnFromActiveSnapshot>[0]);
    expect(queued?.projectStarted).toEqual(CARD);
  });

  it('folds What this confirmed into a CONFIRMATION start card when start confirmation matches', async () => {
    const confirmation: RecordedStandardSetConfirmation = {
      criteriaDigest: '7219d1bad212'.padEnd(64, '0'),
      criteriaMaterial: [
        { key: 'c1', text: 'First criterion holds', verificationMethod: 'Unit tests' },
        { key: 'c2', text: 'Second criterion holds', verificationMethod: 'Screenshot' },
      ],
      confirmedAt: '2026-09-23T05:06:07.000Z',
      confirmedById: 'owner-1',
      startedWith: {
        settings: {
          line: 'PROJECT_BRANCH',
          projectBranchName: 'refs/heads/project/34Tcl0kralZrY8opuLJU4',
          automatic: true,
          maxConcurrentTasks: 2,
          mergeCheckCommand: null,
        },
        differsFromRequest: [],
      },
      criteria: [
        { key: 'c1', ordinal: 1, text: 'First criterion holds', verificationMethod: 'Unit tests', since: 'UNCHANGED' },
        { key: 'c2', ordinal: 2, text: 'Second criterion holds', verificationMethod: 'Screenshot', since: 'UNCHANGED' },
      ],
      wordingRecorded: true,
    };

    // Works across uuid / base62 project id spellings.
    await mount([told(CARD)], { projectId: encodeId(CARD.projectId), confirmation });
    const fold = card()!.querySelector('details.settlement-receipt-fold');
    expect(fold).not.toBeNull();
    expect(fold?.querySelector('.settlement-receipt-when-closed')?.textContent)
      .toBe('What this confirmed · 2 criteria');
    expect(fold?.textContent).toContain('First criterion holds');
    expect(fold?.textContent).toContain('Seal 7219d1bad212');

    // Never attaches for a legacy SWITCH start turn.
    await mount([told({ ...CARD, by: 'SWITCH', criteriaCount: null })], { projectId: CARD.projectId, confirmation });
    expect(card()!.querySelector('details.settlement-receipt-fold')).toBeNull();

    // Never attaches for a later re-confirmation (`startedWith == null`).
    await mount([told(CARD)], { projectId: CARD.projectId, confirmation: { ...confirmation, startedWith: null } });
    expect(card()!.querySelector('details.settlement-receipt-fold')).toBeNull();

    // Never attaches for a different project.
    await mount([told(CARD)], {
      projectId: '01a0cca0-aeaa-7618-bd5a-caccc089108d',
      confirmation,
    });
    expect(card()!.querySelector('details.settlement-receipt-fold')).toBeNull();
  });

  it('detects confirmation start turns across echoed and queued turns', () => {
    const publicId = encodeId(CARD.projectId);
    expect(startConfirmationHandedOver([told(CARD)], [], publicId)).toBe(true);
    expect(startConfirmationHandedOver([], [{ projectStarted: CARD }], publicId)).toBe(true);
    expect(startConfirmationHandedOver([told({ ...CARD, by: 'SWITCH', criteriaCount: null })], [], publicId)).toBe(false);
    expect(startConfirmationHandedOver([told(CARD)], [], '01a0cca0-aeaa-7618-bd5a-caccc089108d')).toBe(false);
    expect(startConfirmationHandedOver([], [], publicId)).toBe(false);
  });
});
