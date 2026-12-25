import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { t as zhT } from './i18n/generated/zh-Hans';
import {
  BRIEF_BUTTON,
  BRIEF_QUIET_MS,
  BRIEF_GROUP_OF,
  BRIEF_GROUP_ROW_LIMIT,
  BRIEF_ITEM_KINDS,
  BRIEF_KIND_LABEL,
  BRIEF_PER_PROJECT_ROWS,
  OWNER_ITEM_PUSH_KINDS,
  briefAge,
  briefChecked,
  briefClosing,
  briefContext,
  briefHeadline,
  briefMore,
  briefQuestion,
  briefRows,
  briefRowsUncapped,
  briefSubline,
  briefTarget,
  briefView,
  compareBriefItems,
  type BriefInput,
  type BriefItem,
  type BriefItemKind,
  type BriefProject,
  type BriefView,
  type OwnerItemKind,
} from './index';

const NOW = '2026-12-16T18:10:40.000Z';
const project = (over: Partial<BriefProject> & Pick<BriefProject, 'id'>): BriefProject => ({
  title: over.id,
  lastActivityAt: null,
  hasCoordinator: true,
  items: [],
  ...over,
});
const item = (kind: BriefItemKind, id: string, waitingSince: string, over: Partial<BriefItem> = {}): BriefItem => ({
  kind,
  id,
  waitingSince,
  ...over,
});
const input = (projects: BriefProject[], over: Partial<BriefInput> = {}): BriefInput => ({
  projects,
  now: NOW,
  checkedAt: '2026-12-16T18:10:00.000Z',
  refreshFailed: false,
  checkedClock: '18:10',
  ...over,
});

describe('kinds and groups', () => {
  it('maps every OwnerItemKind, blockers and both requests, and only a start request is not started', () => {
    const owner = Object.keys(OWNER_ITEM_PUSH_KINDS) as OwnerItemKind[];
    for (const kind of [...owner, 'BLOCKER', 'START_REQUEST', 'DONE_REQUEST'] as BriefItemKind[]) {
      expect(BRIEF_ITEM_KINDS).toContain(kind);
      expect(BRIEF_GROUP_OF[kind], kind).toBe(kind === 'START_REQUEST' ? 'NOT_STARTED' : 'UNDER_WAY');
    }
    expect(BRIEF_ITEM_KINDS).toHaveLength(owner.length + 3);
  });

  it('caps one row per project per group and five rows per group', () => {
    expect(BRIEF_PER_PROJECT_ROWS).toBe(1);
    expect(BRIEF_GROUP_ROW_LIMIT).toBe(5);
  });

  it('has a label and a button for every kind', () => {
    for (const kind of BRIEF_ITEM_KINDS) {
      expect(BRIEF_KIND_LABEL[kind]).toMatch(/^[A-Z ]+$/);
      expect(BRIEF_BUTTON[kind].label.endsWith(' ›')).toBe(true);
      expect(BRIEF_BUTTON[kind].compact.endsWith(' ›')).toBe(true);
    }
  });
});

describe('order', () => {
  const p = project({ id: 'p' });
  const e = (i: BriefItem, pr: BriefProject = p) => ({ item: i, project: pr });

  it('puts the longest wait first', () => {
    const older = e(item('BLOCKER', 'a', '2026-12-01T00:00:00Z'));
    const newer = e(item('PROMOTION_APPROVAL', 'b', '2026-12-02T00:00:00Z'));
    expect([newer, older].sort(compareBriefItems)).toEqual([older, newer]);
  });

  it('settles a tie by the fixed kind order, then project title and ids', () => {
    const at = '2026-12-01T00:00:00Z';
    const blocker = e(item('BLOCKER', 'a', at));
    const merge = e(item('PROMOTION_APPROVAL', 'b', at));
    const done = e(item('DONE_REQUEST', 'c', at));
    expect([blocker, done, merge].sort(compareBriefItems)).toEqual([merge, done, blocker]);
    const inB = e(item('BLOCKER', 'x', at), project({ id: '2', title: 'B' }));
    const inA = e(item('BLOCKER', 'y', at), project({ id: '1', title: 'A' }));
    expect([inB, inA].sort(compareBriefItems)).toEqual([inA, inB]);
  });

  it('puts an unreadable wait last', () => {
    const bad = e(item('BLOCKER', 'a', 'not a time'));
    const good = e(item('BLOCKER', 'b', '2026-12-01T00:00:00Z'));
    expect([bad, good].sort(compareBriefItems)).toEqual([good, bad]);
  });
});

describe('per-project cap', () => {
  const projects = [
    project({
      id: 'ios',
      items: [
        item('BLOCKER', 'b2', '2026-09-01T00:00:00Z'),
        item('BLOCKER', 'b1', '2026-08-22T00:00:00Z'),
        item('COORDINATOR_QUESTION', 'q', '2026-12-01T00:00:00Z'),
        item('START_REQUEST', 's', '2026-12-10T00:00:00Z'),
      ],
    }),
    project({ id: 'other', items: [item('BLOCKER', 'o', '2026-08-30T00:00:00Z')] }),
  ];

  it('draws each project once per group, at its oldest item, and counts the rest on it', () => {
    const rows = briefRows(projects, 'UNDER_WAY', NOW);
    expect(rows.map((r) => [r.projectId, r.itemId, r.more])).toEqual([
      ['ios', 'b1', '+2 more items on this project'],
      ['other', 'o', null],
    ]);
    expect(briefRows(projects, 'NOT_STARTED', NOW).map((r) => r.itemId)).toEqual(['s']);
  });

  it('expands to every item, oldest first', () => {
    expect(briefRowsUncapped(projects, 'UNDER_WAY', NOW).map((r) => r.itemId)).toEqual(['b1', 'o', 'b2', 'q']);
  });

  it('names the kind when the rest share one, and items otherwise', () => {
    expect(briefMore([])).toBeNull();
    expect(briefMore(['BLOCKER'])).toBe('+1 more blocker on this project');
    expect(briefMore(Array(7).fill('BLOCKER'))).toBe('+7 more blockers on this project');
    expect(briefMore(['COORDINATOR_QUESTION', 'COORDINATOR_QUESTION'])).toBe('+2 more questions on this project');
    expect(briefMore(['BLOCKER', 'ESCALATED'])).toBe('+2 more items on this project');
    expect(briefMore(['ESCALATED'])).toBe('+1 more escalated item on this project');
  });
});

describe('row copy', () => {
  const p = { title: 'Session handoff', mainBranch: null };
  const at = '2026-12-14T18:10:40.000Z';

  it('writes each kind’s question line', () => {
    expect(briefQuestion(item('BLOCKER', 'b', at, { text: 'Allow background refresh on cellular data?' }), p))
      .toBe('Allow background refresh on cellular data?');
    expect(briefQuestion(item('BLOCKER', 'b', at), p)).toBe('A blocker needs you');
    expect(briefQuestion(item('COORDINATOR_QUESTION', 'q', at, { text: 'How often?' }), p)).toBe('How often?');
    expect(briefQuestion(item('ESCALATED', 'e', at, { text: 'Landing check failed' }), p)).toBe('Now yours: Landing check failed');
    expect(briefQuestion(item('PROMOTION_APPROVAL', 'm', at), p)).toBe('Merge "Session handoff" to main?');
    expect(briefQuestion(item('PROMOTION_APPROVAL', 'm', at), { ...p, mainBranch: 'trunk' })).toBe('Merge "Session handoff" to trunk?');
    expect(briefQuestion(item('FUSE_PAUSED', 'f', at), p)).toBe('The coordinator paused itself at its spend limit');
    expect(briefQuestion(item('LANDED_WITHOUT_CONFIRMATION', 'l', at), p)).toBe('Work landed on main without your confirmation');
    expect(briefQuestion(item('DONE_REQUEST', 'd', at), p)).toBe('Record "Session handoff" done?');
    expect(briefQuestion(item('DONE_REQUEST', 'd', at, { gapCount: 0 }), p)).toBe('Record "Session handoff" done? No gaps declared.');
    expect(briefQuestion(item('DONE_REQUEST', 'd', at, { gapCount: 1 }), p)).toBe('Record "Session handoff" done? 1 gap declared.');
    expect(briefQuestion(item('START_REQUEST', 's', at), p)).toBe('Start "Session handoff"?');
  });

  it('writes each kind’s context line', () => {
    expect(briefContext(item('BLOCKER', 'b', at, { severity: 'CRITICAL' }), p, NOW)).toBe('Session handoff · Critical · 2d');
    expect(briefContext(item('BLOCKER', 'b', at), p, NOW)).toBe('Session handoff · 2d');
    expect(briefContext(item('COORDINATOR_QUESTION', 'q', at), p, NOW)).toBe('Session handoff · from the coordinator · 2d');
    expect(briefContext(item('PROMOTION_APPROVAL', 'm', at, { taskCount: 24 }), p, NOW))
      .toBe('Landing policy Ask me · candidate includes 24 tasks · 2d');
    expect(briefContext(item('PROMOTION_APPROVAL', 'm', at), p, NOW)).toBe('Landing policy Ask me · 2d');
    expect(briefContext(item('ESCALATED', 'e', at), p, NOW)).toBe('Session handoff · 2d');
    expect(briefContext(item('DONE_REQUEST', 'd', at), p, NOW)).toBe('requested 2d ago');
    expect(briefContext(item('START_REQUEST', 's', at, { taskCount: 1 }), p, NOW)).toBe('1 task · requested 2d ago');
    expect(briefContext(item('START_REQUEST', 's', NOW, { taskCount: 8 }), p, NOW)).toBe('8 tasks · requested just now');
  });

  it('measures ages like the project list does', () => {
    expect(briefAge('2026-12-16T18:10:10.000Z', NOW)).toBe('<1m');
    expect(briefAge('2026-12-16T17:50:40.000Z', NOW)).toBe('20m');
    expect(briefAge('2026-12-16T16:10:40.000Z', NOW)).toBe('2h');
    expect(briefAge('2026-12-17T00:00:00.000Z', NOW)).toBeNull();
    expect(briefAge(null, NOW)).toBeNull();
  });

  it('opens the existing review surface for each kind', () => {
    const t = (i: BriefItem) => briefTarget(i, 'p1');
    expect(t(item('BLOCKER', 'b', at))).toEqual({ surface: 'PROJECT_PAGE', projectId: 'p1', anchor: 'blocker-b' });
    expect(t(item('COORDINATOR_QUESTION', 'q', at))).toMatchObject({ anchor: 'question-q' });
    expect(t(item('PROMOTION_APPROVAL', 'm', at, { landingCandidateId: 'c' }))).toMatchObject({ anchor: 'promotion' });
    expect(t(item('PROMOTION_APPROVAL', 'm', at, { promotionId: 'pr' }))).toMatchObject({ anchor: 'promotion-pr' });
    expect(t(item('PROMOTION_APPROVAL', 'm', at))).toMatchObject({ anchor: 'open-item-m' });
    expect(t(item('ESCALATED', 'e', at))).toMatchObject({ anchor: 'open-item-e' });
    expect(t(item('FUSE_PAUSED', 'f', at))).toMatchObject({ anchor: 'fuse-f' });
    expect(t(item('LANDED_WITHOUT_CONFIRMATION', 'l', at))).toMatchObject({ anchor: 'open-item-l' });
    expect(t(item('DONE_REQUEST', 'd', at))).toMatchObject({ anchor: 'done-request' });
    expect(t(item('START_REQUEST', 's', at))).toEqual({ surface: 'COORDINATOR', projectId: 'p1', intent: 'start-project' });
  });

  it('offers the coordinator on blockers, escalations and start requests, by whether one is bound', () => {
    const bound = project({ id: 'a', items: [item('BLOCKER', 'b', at), item('FUSE_PAUSED', 'f', '2026-12-15T00:00:00Z')] });
    const none = project({ id: 'z', hasCoordinator: false, items: [item('ESCALATED', 'e', at)] });
    const rows = briefRowsUncapped([bound, none], 'UNDER_WAY', NOW);
    expect(rows.map((r) => [r.itemId, r.secondary])).toEqual([
      ['e', 'Start a coordinator'], // same wait: ESCALATED settles the tie before BLOCKER
      ['b', 'Reply to coordinator'],
      ['f', null],
    ]);
    expect(rows[1]!.secondaryTarget).toEqual({ surface: 'COORDINATOR', projectId: 'a', intent: null });
  });
});

describe('headline, rest and closing', () => {
  it('counts things and projects, with singulars', () => {
    expect(briefHeadline(19, 6, false)).toBe('19 things need you, across 6 projects.');
    expect(briefHeadline(1, 1, false)).toBe('1 thing needs you, across 1 project.');
    expect(briefHeadline(0, 0, false)).toBe('Nothing needs you.');
    expect(briefHeadline(19, 6, true)).toBe('19 things needed you, across 6 projects.');
    expect(briefHeadline(0, 0, true)).toBe('Nothing needed you.');
    expect(briefSubline(5, true)).toBe('5 other projects moved today.');
    expect(briefSubline(1, false)).toBe('1 project moved today.');
    expect(briefSubline(0, true)).toBeNull();
  });

  it('closes by what it knows', () => {
    expect(briefClosing(true, false)).toBe('No other project is asking for you.');
    expect(briefClosing(false, false)).toBe('No project is asking for you.');
    expect(briefClosing(true, true)).toBe("Can't say whether anything else is asking for you.");
    expect(briefChecked('2026-12-16T18:10:00.000Z', NOW)).toBe('Checked 40s ago');
    expect(briefChecked(NOW, NOW)).toBe('Checked just now');
    expect(briefChecked('2026-12-16T18:00:40.000Z', NOW)).toBe('Checked 10m ago');
  });

  it('splits the projects without items into moved today and quiet', () => {
    const view = briefView(input([
      project({ id: 'a', lastActivityAt: '2026-12-16T10:00:00Z' }),
      project({ id: 'b', lastActivityAt: '2026-12-14T10:00:00Z' }),
      project({ id: 'c', lastActivityAt: null }),
      project({ id: 'd', lastActivityAt: '2026-12-16T10:00:00Z', items: [item('BLOCKER', 'x', '2026-12-01T00:00:00Z')] }),
    ]));
    expect(view.rest).toEqual({ movedToday: '1 moved today ›', quiet: '2 quiet for a day or more ›' });
    expect(view.subline).toBe('1 other project moved today.');
  });
});

describe('states', () => {
  it('zero: two lines and the rest', () => {
    const view = briefView(input([project({ id: 'a', lastActivityAt: '2026-12-16T10:00:00Z' })]));
    expect(view).toMatchObject({
      state: 'ZERO',
      headline: 'Nothing needs you.',
      subline: '1 project moved today.',
      groups: [],
      chips: null,
      closing: 'No project is asking for you.',
    });
  });

  it('many: chips, five rows, and Show all with the item count', () => {
    const projects = Array.from({ length: 7 }, (_, i) =>
      project({ id: `p${i}`, items: [item('BLOCKER', `b${i}`, `2026-12-0${i + 1}T00:00:00Z`), item('BLOCKER', `c${i}`, '2026-12-10T00:00:00Z')] }));
    const view = briefView(input(projects));
    expect(view.state).toBe('MANY');
    expect(view.chips).toEqual([{ kind: 'ALL', label: 'All 14' }, { kind: 'BLOCKER', label: 'Blockers 14' }]);
    expect(view.groups[0]).toMatchObject({ count: 14, note: 'first 5 shown', showAll: 'Show all 14 ›' });
    expect(view.groups[0]!.rows).toHaveLength(5);
  });

  it('failed: banner, past tense, no rest, and it cannot vouch for the rest', () => {
    const view = briefView(input([project({ id: 'a', items: [item('BLOCKER', 'b', '2026-12-01T00:00:00Z')] })], { refreshFailed: true }));
    expect(view).toMatchObject({
      stale: true,
      banner: { text: "Couldn't refresh. Showing what was true at 18:10.", action: 'Retry' },
      headline: '1 thing needed you, across 1 project.',
      subline: null,
      rest: null,
      closing: "Can't say whether anything else is asking for you.",
      checked: 'Last checked 18:10',
    });
  });
});

interface BriefCase {
  case: string;
  covers: string[];
  input: BriefInput;
  expect: BriefView;
}

const fixture = JSON.parse(readFileSync(path.join(__dirname, 'projects-brief.fixture.json'), 'utf8')) as {
  rules: Record<string, string>;
  order: { kinds: BriefItemKind[] };
  limits: { perProjectRows: number; groupRows: number; quietMs: number };
  cases: BriefCase[];
};

describe('projects-brief.fixture.json', () => {
  it.each(fixture.cases.map((c) => [c.case, c] as const))('%s', (_name, c) => {
    expect(briefView(c.input)).toEqual(c.expect);
  });

  it('has at least one case for every rule, and tags only known rules', () => {
    const covered = new Set(fixture.cases.flatMap((c) => c.covers));
    for (const rule of Object.keys(fixture.rules)) expect(covered.has(rule), rule).toBe(true);
    for (const tag of covered) expect(Object.keys(fixture.rules), tag).toContain(tag);
  });

  it('covers the normal, zero, many and failed states', () => {
    const views = fixture.cases.map((c) => c.expect);
    expect(views.some((v) => v.state === 'NORMAL' && !v.stale)).toBe(true);
    expect(views.some((v) => v.state === 'ZERO' && !v.stale)).toBe(true);
    expect(views.some((v) => v.state === 'MANY' && !v.stale)).toBe(true);
    expect(views.some((v) => v.stale)).toBe(true);
  });

  it('draws a row of every kind somewhere', () => {
    const drawn = new Set(fixture.cases.flatMap((c) => c.expect.groups.flatMap((g) => g.rows.map((r) => r.kind))));
    expect([...drawn].sort()).toEqual([...BRIEF_ITEM_KINDS].sort());
  });

  it('states the order and limits the module uses', () => {
    expect(fixture.order.kinds).toEqual(BRIEF_ITEM_KINDS);
    expect(fixture.limits).toEqual({
      perProjectRows: BRIEF_PER_PROJECT_ROWS,
      groupRows: BRIEF_GROUP_ROW_LIMIT,
      quietMs: BRIEF_QUIET_MS,
    });
  });

  it('localizes the Brief in zh-Hans while keeping English as the default', () => {
    const board = fixture.cases[0]!;
    const zhView = briefView(board.input, zhT);
    expect(zhView.headline).toContain('需要你处理');
    expect(zhView.groups.map((g) => g.title)).toEqual(['已在推进的工作', '尚未开始']);
    expect(zhView.groups[0]!.rows[0]!.kindLabel).toBe('阻塞');
    expect(zhView.groups[0]!.rows[0]!.button).toBe('打开阻塞 ›');
    expect(zhView.groups[0]!.rows[0]!.secondary).toBe('回复协调者');
    expect(zhView.closing).toBe('没有其他项目需要你处理。');
    expect(zhView.checked).toBe('40 秒前检查');
  });
});
