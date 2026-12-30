// @vitest-environment jsdom
import { act, useState, type ReactNode } from 'react';
import type { LandingHoldDto, LandingHoldLineItem, LandingHoldSubject, ProjectLandingCandidateDto, QueuedMergeDto, SessionMergeHoldDto } from '@orbit/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api, type SessionDetail } from '../api';
import { holdTime } from '../lib/landingHold';
import { acme, clear, drawIn, OWN, settle } from '../test/teamAccount';
import { WIKOVA_NOW, wikovaCandidate } from '../test/landingCandidateFixtures';
import { CandidateReceiptCard } from './CandidateReceiptCard';
import { SessionOutputs } from './SessionOutputs';

// Hold main on the web (docs/landing-hold-design.md §6 A–D and F): the request card, the holder's row, the queued merge,
// the line, Merge now, the reminder and the result.

vi.mock('../api', async (actual) => {
  const real = await actual<typeof import('../api')>();
  const mock = vi.fn();
  return {
    ...real, api: mock,
    mergeSessionToMain: (id: string, targetBranch?: string) => mock(`/sessions/${id}/merge`, { method: 'POST', body: { targetBranch } }),
  };
});
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

const NOW = WIKOVA_NOW;
const iso = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();
const clock = (minutes: number) => holdTime(iso(minutes));
const TEAM_ACCOUNTS: LandingHoldSubject = { projectId: 'P', candidateId: 'C', title: 'Implement team accounts', private: false };
const PRIVATE: LandingHoldSubject = { projectId: null, candidateId: null, title: null, private: true };

const hold = (over: Partial<LandingHoldDto> = {}): LandingHoldDto => ({
  id: 'H', state: 'HELD', outcome: null, reason: null, branch: 'develop', heldFor: TEAM_ACCOUNTS, requestedAt: iso(-80), approvedAt: iso(-60),
  heldAt: iso(-60), heldUntil: iso(60), endedAt: null, freedAt: null, waitingCount: 3, request: null,
  mergeFirst: { checksMayStartAgain: true, checkMinutes: 70, minutesLeft: 60, enoughForARound: false },
  actions: { approve: false, decline: false, extend: true, release: true }, ...over,
});
const requested = (request: Partial<NonNullable<LandingHoldDto['request']>> = {}, over: Partial<LandingHoldDto> = {}): LandingHoldDto => hold({
  state: 'REQUESTED', approvedAt: null, heldAt: null, heldUntil: null, waitingCount: 0, mergeFirst: null,
  request: {
    movesDuringChecks: 2, checkMinutes: 70, movesLast24Hours: 31, defaultLimitMinutes: 120, maxLimitMinutes: 180, proposedUntil: iso(120),
    takenBy: null, waitsFor: null, ...request,
  },
  actions: { approve: true, decline: true, extend: false, release: false }, ...over,
});
const item = (over: Partial<LandingHoldLineItem>): LandingHoldLineItem => ({
  kind: 'SESSION_MERGE', id: 'S1', title: 'Show a sandbox’s CPU', private: false, position: 1, state: 'READY', sourceSha: '88da62b0000000', queuedAt: iso(-40),
  checkingSince: null, skippedReason: null, actions: { mergeFirst: true }, ...over,
});
const LINE = [
  item({}),
  item({ kind: 'PROJECT_LANDING', id: 'C2', title: 'Switch machines', position: 2, sourceSha: '13364a00000000' }),
  item({ kind: 'PULL_REQUEST', id: 'PR1', title: 'Bump eslint', position: 3, actions: { mergeFirst: false } }),
  item({ kind: 'LAND_PROMOTION', id: 'J1', title: 'Team billing', position: 4, state: 'SKIPPED', skippedReason: 'NOT_CLAIMED', actions: { mergeFirst: false } }),
  item({ id: null, title: null, private: true, position: 5, sourceSha: null, actions: { mergeFirst: false } }),
  item({ kind: 'PROJECT_LANDING', id: 'C3', title: 'Wiki graph', position: 6, state: 'CHECKING', sourceSha: null, queuedAt: null, checkingSince: iso(-18), actions: { mergeFirst: false } }),
];
const queued = (over: Partial<QueuedMergeDto> = {}): QueuedMergeDto => ({
  holdId: 'H', branch: 'develop', holdState: 'HELD', heldFor: TEAM_ACCOUNTS, heldUntil: iso(60), position: 2, sourceSha: '13364a0ffffffff', newerCommits: 0,
  queuedAt: iso(-5), requestedBy: 'USER', skippedAt: null, skippedReason: null, mayNeedRecheck: false, actions: { cancel: true, includeNewer: false }, ...over,
});
const before: SessionMergeHoldDto = { holdId: 'H', branch: 'develop', heldFor: TEAM_ACCOUNTS, heldUntil: iso(60) };

const apiMock = vi.mocked(api);
let answers: Record<string, () => unknown>;
beforeEach(() => {
  answers = { '/landing-holds/H': () => ({ hold: hold(), items: LINE }) };
  apiMock.mockReset().mockImplementation(async (path: string) => answers[path]?.() ?? {});
});
afterEach(async () => { await clear(); localStorage.clear(); });

const text = () => document.body.textContent ?? '';
const buttons = () => [...document.querySelectorAll<HTMLButtonElement>('button, [role="menuitem"]')];
const find = (label: string) => buttons().find((b) => b.textContent === label || b.getAttribute('aria-label') === label);
const press = async (label: string) => {
  const target = find(label);
  if (!target) throw new Error(`no ${label} among: ${buttons().map((b) => b.textContent).join(' | ')}`);
  await act(async () => { target.focus(); target.click(); });
  await settle();
};
/** Everything written: [path, body]. */
const posts = () => apiMock.mock.calls.filter(([, init]) => init?.method === 'POST').map(([path, init]) => [path, init?.body]);

const draw = (children: ReactNode, team = false) => drawIn(team ? acme('ADMIN') : OWN, team ? [OWN, acme('ADMIN')] : [OWN], children);
const card = (over: Partial<ProjectLandingCandidateDto>, now = NOW) => draw(
  <CandidateReceiptCard candidate={wikovaCandidate({ state: 'VERIFYING', reviewHolder: null, needsOwnerReason: null, gateVerdict: null, ...over })} projectId="P" variant="inline" compact now={now} />,
);
const bar = (over: Partial<SessionDetail>, onMerge = vi.fn()) => draw(
  <SessionOutputs
    detail={{
      id: 'S', isolationStatus: 'worktree', branch: 'orbit/feedback-cards', changedFiles: [{ path: 'a.ts', additions: 1, deletions: 0 }], worktreeDirty: false,
      mergeStatus: null, mergeTarget: 'develop', mergeTargets: ['develop', 'other'], ...over,
    } as unknown as SessionDetail}
    onMergeToMain={onMerge}
  />,
);

describe('the request card', () => {
  it("shows the server's figures and approves at the limit chosen", async () => {
    await card({ hold: requested() });
    const asked = document.querySelector('[data-hold-request="open"]')!.textContent!;
    expect(asked).toContain('Hold develop for “Implement team accounts”?');
    expect(asked).toContain('develop moved during its last 2 checks, so they had to start over. One check takes about 70 min. develop has moved 31 times in the last 24 hours.');
    expect(asked).toContain("While it's held, other merges into develop wait in line");
    expect(asked).toContain(`2 hoursuntil ${clock(120)}`);
    await act(async () => document.querySelector<HTMLElement>('[role="combobox"]')!.click());
    await settle();
    expect([...document.querySelectorAll('[role="option"]')].map((o) => o.textContent)).toEqual(['30 min', '1 hour', '1 h 30 min', '2 hours', '2 h 30 min', '3 hours']);
    await act(async () => {
      const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((o) => o.textContent === '3 hours')!;
      option.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' }));
      option.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'mouse' }));
      option.click();
    });
    await settle();
    expect(text()).toContain(`until ${clock(180)}`);
    await press('Hold develop');
    expect(posts()).toEqual([['/landing-holds/H/approve', { limitMinutes: 180 }]]);
  });

  it('is turned down with Not now, and leaves out what was never measured', async () => {
    await card({ hold: requested({ checkMinutes: null, movesDuringChecks: 0 }) });
    expect(text()).not.toContain('One check takes');
    expect(text()).not.toContain('had to start over');
    await press('Not now');
    expect(posts()).toEqual([['/landing-holds/H/decline', undefined]]);
  });

  it('says the branch is already held when another request was approved first, and offers no approval', async () => {
    await card({ hold: requested({ takenBy: { ...TEAM_ACCOUNTS, title: 'Wiki graph' }, waitsFor: 'HOLD' }, { actions: { approve: false, decline: true, extend: false, release: false } }) });
    expect(document.querySelector('[data-hold-request="taken"]')!.textContent).toContain('develop is already held for “Wiki graph”.');
    expect(find('Hold develop')).toBeUndefined();
    expect(find('Not now')).toBeDefined();
  });

  it("shows the server's refusal of an approval that came second", async () => {
    answers['/landing-holds/H/approve'] = () => { throw new ApiError('develop is already held.', 409, 'LANDING_HOLD_TAKEN'); };
    await card({ hold: requested() });
    await press('Hold develop');
    expect(document.querySelector('[role="alert"]')!.textContent).toContain('develop is already held.');
  });

  it('is started without a request by whoever may', async () => {
    await card({ canHold: true });
    await press('Hold main…');
    await press('Hold main');
    expect(posts()).toEqual([[expect.stringMatching(/^\/projects\/P\/landings\/.+\/hold$/), { limitMinutes: 120 }]]);
  });
});

describe("the holder's row", () => {
  it('says until when and how many wait, extends by the time chosen and releases once confirmed', async () => {
    await card({ hold: hold() });
    const row = document.querySelector('.hold-row')!;
    expect(row.textContent).toBe(`Holding develop until ${clock(60)}3 waiting ›`);
    await press('Extend…');
    expect(text()).toContain(`until ${clock(90)}`);
    await press('Extend');
    await press('Release develop');
    expect(posts()).toEqual([['/landing-holds/H/extend', { minutes: 30 }]]);
    const confirm = buttons().filter((b) => b.textContent === 'Release develop').at(-1)!;
    await act(async () => confirm.click());
    await settle();
    expect(posts().at(-1)).toEqual(['/landing-holds/H/release', undefined]);
  });

  it('offers neither to whoever may not', async () => {
    await card({ hold: hold({ actions: { approve: false, decline: false, extend: false, release: false } }) });
    expect(find('Extend…')).toBeUndefined();
    expect(find('Release develop')).toBeUndefined();
    expect(find('3 waiting ›')).toBeDefined();
  });

  it('says the branch is still being taken before it holds', async () => {
    await card({ hold: hold({ state: 'TAKING', heldAt: null, heldUntil: null }) });
    expect(document.querySelector('.hold-row')!.textContent).toContain('Taking develop once the merges under way finish');
  });
});

describe('the reminder and the results', () => {
  it('asks 15 minutes before the end, and extends by 30', async () => {
    await card({ hold: hold({ heldUntil: iso(15), waitingCount: 5 }) });
    expect(document.querySelector('[data-hold-reminder]')!.textContent)
      .toContain('develop is held for 15 more minutes“Implement team accounts” is still checking. 5 merges are waiting.');
    await press('Extend 30 min');
    expect(posts()).toEqual([['/landing-holds/H/extend', { minutes: 30 }]]);
  });

  it("stops asking after Don't extend until the end time changes, and writes nothing", async () => {
    await card({ hold: hold({ heldUntil: iso(10) }) });
    await press("Don't extend");
    expect(document.querySelector('[data-hold-reminder]')).toBeNull();
    expect(posts()).toEqual([]);
    await clear();
    await card({ hold: hold({ heldUntil: iso(12) }) });
    expect(document.querySelector('[data-hold-reminder]')).not.toBeNull();
  });

  it('does not ask earlier, of a holder that has passed, or of whoever may not extend', async () => {
    for (const [candidate, over] of [
      [{}, { heldUntil: iso(16) }], [{ state: 'QUEUED_TO_LAND' }, { heldUntil: iso(5) }],
      [{}, { heldUntil: iso(5), actions: { approve: false, decline: false, extend: false, release: true } }],
    ] as Array<[Partial<ProjectLandingCandidateDto>, Partial<LandingHoldDto>]>) {
      await card({ ...candidate, hold: hold(over) });
      expect(document.querySelector('[data-hold-reminder]')).toBeNull();
      await clear();
    }
  });

  it.each([
    [{ outcome: 'LANDED', waitingCount: 3 }, 'LANDED', '“Implement team accounts” landed3 queued merges are next, one at a time.'],
    [{ outcome: 'FAILED', waitingCount: 3 }, 'FAILED', "“Implement team accounts” didn't pass its checksdevelop is no longer held. 3 queued merges are next, one at a time."],
    [{ outcome: 'EXPIRED', waitingCount: 0 }, 'VERIFYING', '“Implement team accounts” reached the end of its holddevelop is no longer held. The landing goes on without it.'],
    [{ outcome: 'RELEASED', waitingCount: 1 }, 'VERIFYING', '“Implement team accounts” gave develop back earlydevelop is no longer held. The landing goes on without it. 1 queued merge is next.'],
  ] as const)('says how it ended: %o', async (over, state, words) => {
    const ended = hold({ state: 'DRAINING', heldUntil: null, endedAt: iso(0), mergeFirst: null, ...over });
    answers['/landing-holds/H'] = () => ({ hold: ended, items: [] });
    await card({ state, hold: ended });
    expect(document.querySelector('[data-hold-result]')!.textContent).toBe(words);
  });
});

describe("a session's merge", () => {
  it('is queued by the button while a landing holds its target, and says whose and until when', async () => {
    const merge = vi.fn();
    await bar({ mergeHold: before }, merge);
    expect(text()).toContain(`develop is held for “Implement team accounts” until ${clock(60)}, unless extended.`);
    await press('Queue merge to develop');
    expect(merge).toHaveBeenCalledWith('develop');
  });

  it('shows its place, the commit that goes in, what is not included, and the way out', async () => {
    await bar({ queuedMerge: queued({ newerCommits: 2, actions: { cancel: true, includeNewer: true } }) });
    expect(find('Merge queued · #2')).toBeDefined();
    expect(find('Merge to develop')).toBeUndefined();
    const note = document.querySelector('[data-queued-merge]')!.textContent!;
    expect(note).toContain('Merges 13364a0 automatically when its turn comes.');
    expect(note).toContain(`develop is held for “Implement team accounts” until ${clock(60)}, unless extended.`);
    expect(note).toContain('2 newer commits not included · Include them');
    await press('Include them');
    await press('Cancel queued merge');
    expect(posts()).toEqual([['/sessions/S/queued-merge/include-newer', undefined], ['/sessions/S/queued-merge/cancel', undefined]]);
  });

  it('stays shown while the worktree is dirty or a turn runs, beside Commit', async () => {
    await bar({ queuedMerge: queued(), worktreeDirty: true });
    expect(find('Merge queued · #2')).toBeDefined();
    expect(document.querySelector('.hold-warn')).toBeNull();
  });

  it('offers the merge again once cancelled', async () => {
    await bar({ queuedMerge: null, mergeHold: before });
    expect(find('Queue merge to develop')).toBeDefined();
    expect(document.querySelector('[data-queued-merge]')).toBeNull();
  });

  it('says the branch is no longer held once released, and why it was passed over', async () => {
    await bar({ queuedMerge: queued({ holdState: 'DRAINING', heldUntil: null, skippedAt: iso(0), skippedReason: 'RUNNER_OFFLINE', mayNeedRecheck: true }) });
    const note = document.querySelector('[data-queued-merge]')!.textContent!;
    expect(note).toContain('develop is no longer held. The merges in line go in one at a time.');
    expect(note).toContain('Its turn came, but its machine is offline. It keeps its place and is tried again.');
    expect(note).toContain('If develop moves before its turn, it has to be checked again.');
    expect(note).not.toContain('is held for');
  });

  it('is an ordinary merge into a branch nobody holds, and with the switch off', async () => {
    await bar({ mergeHold: { ...before, branch: 'other' } });
    expect(find('Merge to develop')).toBeDefined();
    await clear();
    apiMock.mockClear();
    await bar({});
    expect(find('Merge to develop')).toBeDefined();
    await clear();
    await card({});
    expect(document.querySelector('[class^="hold-"]')).toBeNull();
    expect(apiMock.mock.calls.filter(([path]) => String(path).includes('landing-hold'))).toEqual([]);
  });

  it('is not said to wait once it has merged', async () => {
    await bar({ mergeHold: before, mergeStatus: 'merged' });
    expect(document.querySelector('[data-merge-hold]')).toBeNull();
  });
});

describe('the line', () => {
  it('lists all four kinds in order, and offers Merge this first only for ready session merges and project landings', async () => {
    await bar({ queuedMerge: queued() });
    await press('Merge queued · #2');
    const rows = [...document.querySelectorAll('.hold-line-item')].map((li) => li.textContent);
    expect(document.querySelector('.hold-line-head')!.textContent).toBe(`developHelduntil ${clock(60)}`);
    expect(rows).toEqual([
      `●Implement team accountsHeld since ${clock(-60)}`,
      `1Show a sandbox’s CPUSession merge · 88da62b · queued ${clock(-40)}⋯`,
      `2Switch machinesProject landing · 13364a0 · queued ${clock(-40)}⋯`,
      `3Bump eslintPull request · 88da62b · queued ${clock(-40)}`,
      '4Team billingPromotion · 88da62b · skipped: no machine picked it up',
      `5Another member's workSession merge · queued ${clock(-40)}`,
      `6Wiki graphProject landing · checking since ${clock(-18)}`,
    ]);
    await press('Actions for Show a sandbox’s CPU');
    expect([...document.querySelectorAll('[role="menuitem"]')].map((m) => m.textContent)).toEqual(['Merge this first…', 'Open session']);
  });

  it("names nothing of another member's private landing in a team", async () => {
    answers['/landing-holds/H'] = () => ({ hold: hold({ heldFor: PRIVATE }), items: [LINE[4]] });
    await draw(<SessionOutputs detail={{ id: 'S', isolationStatus: 'worktree', branch: 'orbit/x', changedFiles: [{ path: 'a.ts', additions: 1, deletions: 0 }], worktreeDirty: false, queuedMerge: queued({ heldFor: PRIVATE }) } as unknown as SessionDetail} onMergeToMain={() => undefined} />, true);
    expect(text()).toContain("develop is held for another member's work until");
    await press('Merge queued · #2');
    const line = document.querySelector('.hold-line')!;
    expect([...line.querySelectorAll('.hold-line-title')].map((el) => el.textContent)).toEqual(["Another member's work", "Another member's work"]);
    expect(line.querySelectorAll('a, .hold-more')).toHaveLength(0);
  });
});

describe('Merge now', () => {
  const ask = async () => {
    await bar({ queuedMerge: queued() });
    await press('Merge queued · #2');
    await press('Actions for Switch machines');
    await press('Merge this first…');
  };
  const answered = (over: object) => { answers['/landing-holds/H/merge-first'] = () => ({ outcome: 'GOING_IN', reason: null, message: null, hold: hold(), ...over }); };

  it('states its cost and, with too little time left for another round, offers to extend with it', async () => {
    answered({ hold: hold({ heldUntil: iso(90) }) });
    await ask();
    const dialog = document.querySelector('[role="dialog"].orbit-dialog')!.textContent!;
    expect(dialog).toContain('Merge this before “Implement team accounts”?');
    expect(dialog).toContain(`develop will change, so “Implement team accounts” may have to check again (about 70 min). The hold ends at ${clock(60)}.`);
    expect(dialog).toContain(`The time left is not enough for another check. Extending adds 30 min, until ${clock(90)}.`);
    await press('Merge first and extend');
    expect(posts()).toEqual([['/landing-holds/H/merge-first', { kind: 'PROJECT_LANDING', id: 'C2', extendMinutes: 30 }]]);
    expect(document.querySelector('[data-merge-first]')!.textContent).toBe(`It is going into develop now. The hold now ends at ${clock(90)}.`);
  });

  it('does not offer to extend when there is time, and leaves the end alone', async () => {
    answers['/landing-holds/H'] = () => ({ hold: hold({ mergeFirst: { checksMayStartAgain: true, checkMinutes: 20, minutesLeft: 60, enoughForARound: true } }), items: LINE });
    answered({ outcome: 'MERGED' });
    await ask();
    expect(find('Merge first and extend')).toBeUndefined();
    await press('Merge first');
    expect(posts()).toEqual([['/landing-holds/H/merge-first', { kind: 'PROJECT_LANDING', id: 'C2' }]]);
    expect(document.querySelector('[data-merge-first]')!.textContent).toBe('It merged into develop.');
  });

  it.each([
    [{ outcome: 'STILL_WAITING', reason: 'TURN_RUNNING' }, "It couldn't go in now: a turn was running in the session. It keeps its place in line."],
    [{ outcome: 'REFUSED', message: 'The branch conflicts with develop.' }, 'It was refused and left the line. The branch conflicts with develop.'],
  ])('shows the answer %o', async (over, words) => {
    answered(over);
    await ask();
    await press('Merge first');
    expect(document.querySelector('[data-merge-first]')!.textContent).toBe(words);
  });

  it('before anything is queued puts the merge in line, then gives it the turn; refused the turn, it stays in line', async () => {
    answers['/sessions/S/merge'] = () => ({ outcome: 'QUEUED_BEHIND_HOLD' });
    answers['/landing-holds/H/merge-first'] = () => { throw new ApiError('Something else is being merged.', 409, 'LANDING_HOLD_BUSY'); };
    await bar({ mergeHold: before });
    await press('Merge now instead…');
    await press('Merge first');
    const alert = document.querySelector('.orbit-dialog [role="alert"]')!.textContent!;
    expect(alert).toContain('Something else is being merged.');
    expect(alert).toContain('The merge is queued and keeps its place in line.');
    answered({});
    await press('Merge first');
    expect(posts().map(([path]) => path)).toEqual(['/sessions/S/merge', '/landing-holds/H/merge-first', '/landing-holds/H/merge-first']);
    expect(posts()[2]![1]).toEqual({ kind: 'SESSION_MERGE', id: 'S' });
  });

  it('simply goes in, with no second call, when the hold ended before the merge was sent', async () => {
    answers['/sessions/S/merge'] = () => ({ mergeStatus: 'pending' });
    await bar({ mergeHold: before });
    await press('Merge now instead…');
    await press('Merge first');
    expect(posts().map(([path]) => path)).toEqual(['/sessions/S/merge']);
    expect(document.querySelector('[data-merge-first]')!.textContent).toBe('It is going into develop now.');
  });

  it('does not say anything is queued when the merge itself could not be sent', async () => {
    answers['/sessions/S/merge'] = () => { throw new ApiError('The machine is offline.', 409); };
    await bar({ mergeHold: before });
    await press('Merge now instead…');
    await press('Merge first');
    expect(posts().map(([path]) => path)).toEqual(['/sessions/S/merge']);
    expect(document.querySelector('.orbit-dialog [role="alert"]')!.textContent).toContain('The machine is offline.');
    expect(text()).not.toContain('The merge is queued');
    expect(document.querySelector('[data-merge-first]')).toBeNull();
  });

  it('keeps the answer on screen when the bar it was asked from moves on', async () => {
    answers['/sessions/S/merge'] = () => ({ outcome: 'QUEUED_BEHIND_HOLD' });
    answered({});
    let show!: (over: Partial<SessionDetail>) => void;
    function Bar() {
      const [over, setOver] = useState<Partial<SessionDetail>>({ mergeHold: before });
      show = setOver;
      return <SessionOutputs onMergeToMain={() => undefined} detail={{
        id: 'S', isolationStatus: 'worktree', branch: 'orbit/x', changedFiles: [{ path: 'a.ts', additions: 1, deletions: 0 }], worktreeDirty: false, mergeTarget: 'develop', ...over,
      } as unknown as SessionDetail} />;
    }
    await draw(<Bar />);
    await press('Merge now instead…');
    for (const over of [{ queuedMerge: queued() }, { mergeStatus: 'pending' as const }]) {
      await act(async () => show(over));
      expect(find('Merge first')).toBeDefined();
    }
    await press('Merge first');
    expect(document.querySelector('[data-merge-first]')!.textContent).toBe('It is going into develop now.');
    await act(async () => show({ mergeStatus: 'merged' }));
    expect(document.querySelector('[data-merge-first]')).not.toBeNull();
    await press('Close');
    expect(document.querySelector('[data-merge-first]')).toBeNull();
  });

  it('is not offered to whoever may not let a merge in first', async () => {
    answers['/landing-holds/H'] = () => ({ hold: hold({ mergeFirst: null }), items: [] });
    await bar({ mergeHold: before });
    expect(find('Merge now instead…')).toBeUndefined();
  });
});
