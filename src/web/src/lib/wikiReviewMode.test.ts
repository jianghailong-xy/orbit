import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  WIKI_LIMITS,
  WIKI_MAINTENANCE_DAILY_RUN_LIMIT,
  WIKI_MAINTENANCE_LOOKBACK_DAYS,
  WIKI_REJECT_REASON_LABELS,
  WIKI_REJECT_REASONS,
  WIKI_REVIEW_RULES,
  WIKI_DEFAULT_MAINTENANCE_SETTINGS,
  WIKI_DEFAULT_SPACE_SETTINGS,
  type WikiAnchor,
  type WikiChangesetView,
  type WikiEntry,
  type WikiReviewMode,
  type WikiSpaceSettings,
} from '@orbit/shared';
import { WIKI_RETIRE_NOTE, WIKI_REVIEW_REJECT } from './wiki';
import {
  WIKI_AMEND,
  WIKI_AMEND_ANSWER,
  WIKI_AMEND_NOTE,
  WIKI_CANCEL,
  WIKI_CHALLENGED,
  WIKI_CHALLENGE_AFTER_AMEND,
  WIKI_CHALLENGE_AFTER_KEEP,
  WIKI_CHALLENGE_AFTER_RETIRE,
  WIKI_CHALLENGE_WAITS,
  WIKI_CONFIRM,
  WIKI_CONFIRMED,
  WIKI_DAILY_LIMIT_NOTE,
  WIKI_DEFAULT_REVIEW_MODE,
  WIKI_FLOORS_LEAD,
  WIKI_FLOORS_NOTE,
  WIKI_LOOKBACK_CHOICES,
  WIKI_LOOKBACK_UNIT,
  WIKI_MAINTENANCE_EDIT,
  WIKI_MAINTENANCE_NAME,
  WIKI_MODE_DEFAULT,
  WIKI_MODE_LABELS,
  WIKI_MODE_NOTES,
  WIKI_MODE_ORDER,
  WIKI_NOT_SENT_UNREVIEWED,
  WIKI_OFF,
  WIKI_ON,
  WIKI_OPEN_SESSION,
  WIKI_RECONFIRM,
  WIKI_REJECTED,
  WIKI_REJECT_ON_RECORD,
  WIKI_RETIRE,
  WIKI_RETIRE_ANSWER,
  WIKI_REVERTED,
  WIKI_REVERT_KEEPS,
  WIKI_REVERT_RUN,
  WIKI_REVERT_RUN_CONFIRM,
  WIKI_REVERT_TITLE,
  WIKI_REVIEW_MODE_HINT,
  WIKI_REVIEW_MODE_LEAD,
  WIKI_RUNS_A_DAY,
  WIKI_RUN_ADDED,
  WIKI_RUN_AMENDED,
  WIKI_RUN_REINFORCED,
  WIKI_SAVE,
  WIKI_SETTINGS,
  WIKI_ADD_WORKSPACE,
  WIKI_ADD_WORKSPACE_GROUP,
  WIKI_TRASH_CLOSE,
  WIKI_TRASH_CONFIRM,
  WIKI_TRASH_DELETE_PERMANENTLY,
  WIKI_TRASH_KEPT,
  WIKI_TRASH_LEAVES,
  WIKI_TRASH_NOTE,
  WIKI_TRASH_OPEN,
  WIKI_TRASH_OPEN_TRASH,
  WIKI_TRASH_PAGE_EMPTY,
  WIKI_TRASH_PAGE_LEAD,
  WIKI_TRASH_PAGE_TITLE,
  WIKI_TRASH_PURGE_CONFIRM,
  WIKI_TRASH_PURGE_QUESTION,
  WIKI_TRASH_RESTORE,
  WIKI_DANGER_ZONE,
  WIKI_TRASH_TITLE,
  wikiMovedToTrash,
  wikiRestored,
  wikiTrashBody,
  wikiTrashComesBack,
  wikiTrashHolds,
  wikiTrashHoldsWhenEmpty,
  wikiTrashPurgeBody,
  wikiTrashQuestion,
  wikiTrashRowCount,
  wikiTrashRowLine,
  WIKI_SETTINGS_SECTIONS,
  WIKI_WORKSPACE_LEFT_OUT,
  WIKI_WORKSPACES,
  WIKI_WORKSPACES_EMPTY,
  WIKI_WORKSPACES_JOIN,
  WIKI_WORKSPACES_JOIN_NO_REPOSITORY,
  WIKI_WORKSPACES_LEAD,
  WIKI_SETTINGS_TITLE,
  WIKI_SET_UP,
  WIKI_SET_UP_TITLE,
  WIKI_SPOT_CHECK,
  WIKI_SPOT_CHECK_NOTE,
  WIKI_TURN_OFF,
  WIKI_TURN_ON,
  WIKI_VIEW_RUN,
  wikiBrokenAnchors,
  wikiCanConfirm,
  wikiChallengeRef,
  wikiCheckedLine,
  wikiCheckedOnMain,
  wikiEntryAnswerable,
  wikiIsRun,
  wikiLookbackChoice,
  wikiLookbackDays,
  wikiLookbackDaysOffered,
  wikiLookbackLabel,
  wikiMarkBanner,
  wikiModeFallback,
  wikiRecentRows,
  wikiRevertBody,
  wikiRunCounts,
  wikiRunKicker,
  wikiRunSummary,
  wikiRunWhen,
  wikiRunsADay,
  wikiAppliedChanges,
  wikiWorkspaceLabel,
  WIKI_SETTINGS_NUMBERS,
} from './wikiReviewMode';

/**
 * The review mode's words and readings, proved against `src/shared/src/wiki-review-mode.fixture.json`
 * — the same cases OrbitKit's `WikiReviewModeCopyParityTests` reads, so the settings page, an entry's
 * marks, one run's counts and a challenge's anchors are said one way on both clients.
 */

interface Fixture {
  settings: {
    title: string;
    crumb: string;
    sections: string[];
    workspaces: { lead: string; leftOut: string; join: string; joinNoRepository: string; empty: string; add: string; addGroup: string };
    trash: {
      title: string;
      open: string;
      confirm: string;
      note: string;
      leaves: string;
      kept: string;
      question: { name: string; text: string };
      moved: { name: string; text: string };
      comesBack: { repository: string; text: string };
      bodies: Array<{ entries: number | null; documents: number; text: string }>;
      openTrash: string;
      counts: Array<{ wikis: number; settings: string; empty: string; row: string }>;
      page: {
        title: string;
        lead: string;
        empty: string;
        restore: string;
        deletePermanently: string;
        close: string;
        rows: Array<{ deletedAt: string; purgeAt: string; entries: number; text: string }>;
        restored: { name: string; text: string };
        purge: { question: string; confirm: string; bodies: Array<{ entries: number; text: string }> };
      };
    };
    reviewModeHint: string;
    lead: string;
    defaultTag: string;
    modes: Array<{ mode: WikiReviewMode; label: string; note: string; default: boolean }>;
    spotCheck: { title: string; note: string };
    floors: { lead: string; note: string };
    maintenance: {
      name: string;
      off: string;
      on: string;
      setUp: string;
      form: {
        title: string;
        unit: string;
        cancel: string;
        turnOn: string;
        save: string;
        defaults: { dailyRunLimit: number; min: number; max: number };
        lookback: { choices: string[]; says: string[]; unit: string; defaultDays: number; min: number; max: number };
      };
      edit: string;
      turnOff: string;
      runsADay: Array<{ runs: number; says: string }>;
      lookbacks: Array<{ days: number | null; choice: string; offered: number; says: string }>;
      workspaceLabels: Array<{ workspace: Parameters<typeof wikiWorkspaceLabel>[0]; says: string }>;
    };
    fallbacks: Array<{ settings: Partial<WikiSpaceSettings>; says: string | null }>;
  };
  answers: { confirm: string; reject: string; confirmed: string; rejected: string; reasons: string[]; foot: string };
  marks: Array<{
    name: string;
    entry: Pick<WikiEntry, 'status' | 'trust' | 'tainted'>;
    confirm: boolean;
    reject: boolean;
    banner: { tone: string; lead: string; text: string } | null;
    whereUsed: string | null;
  }>;
  checkedLines: Array<{
    verification: { verdict: string; model: string; evidence?: string } | null;
    tainted: boolean;
    who: string | null;
    when: string | null;
    says: string;
  }>;
  runs: Array<{
    name: string;
    view: WikiChangesetView;
    isRun: boolean;
    kicker: string;
    title: string;
    when: string;
    counts: string[];
    added: string[];
    amended: string[];
    reinforced: string[];
    marks: Record<string, string | null>;
    revertOffered: boolean;
    revert: string | null;
  }>;
  revertDialog: {
    title: string;
    keeps: string;
    confirm: string;
    cancel: string;
    action: string;
    view: string;
    openSession: string;
    reverted: string;
    groups: string[];
  };
  recent: Array<{
    name: string;
    items: Array<{ opId: string; at: string; origin: string; changesetId?: string | null; changesetAppliedByMode?: string | null }>;
    rows: Array<{ run?: string; origin?: string; at?: string; items?: string[]; op?: string }>;
  }>;
  challenge: {
    answers: string[];
    after: { label: string; keep: string; amend: string; retire: string };
    retireNote: string;
    waits: string;
    challenged: string;
    amendNote: string;
  };
  challenges: Array<{
    name: string;
    anchors: WikiAnchor[];
    broken: Array<{ state: string; label: string }>;
    ref: string | null;
    checkedOn: string | null;
  }>;
}

function fixture(): Fixture {
  // Vitest runs from src/web; the path is tried from the repository root too, so the test reads the
  // one file whichever directory it is started in.
  const candidates = [
    resolve(process.cwd(), '../shared/src/wiki-review-mode.fixture.json'),
    resolve(process.cwd(), 'src/shared/src/wiki-review-mode.fixture.json'),
  ];
  const path = candidates.find((candidate) => existsSync(candidate));
  if (!path) throw new Error(`wiki-review-mode.fixture.json not found from ${process.cwd()}`);
  return JSON.parse(readFileSync(path, 'utf8')) as Fixture;
}

/** Run `fn` with the process in `tz`: Node re-reads `process.env.TZ` on the next Date call. */
function inTimeZone<T>(tz: string, fn: () => T): T {
  const before = process.env.TZ;
  process.env.TZ = tz;
  try {
    return fn();
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
}

const shared = fixture();

describe('the Wiki settings page says the fixture’s words, in its order', () => {
  const settings = shared.settings;

  it('says the Workspaces card’s words', () => {
    expect(WIKI_WORKSPACES).toBe(settings.sections[1]);
    expect(WIKI_WORKSPACES_LEAD).toBe(settings.workspaces.lead);
    expect(WIKI_WORKSPACE_LEFT_OUT).toBe(settings.workspaces.leftOut);
    expect(WIKI_WORKSPACES_JOIN).toBe(settings.workspaces.join);
    expect(WIKI_WORKSPACES_JOIN_NO_REPOSITORY).toBe(settings.workspaces.joinNoRepository);
    expect(WIKI_WORKSPACES_EMPTY).toBe(settings.workspaces.empty);
    expect(WIKI_ADD_WORKSPACE).toBe(settings.workspaces.add);
    expect(WIKI_ADD_WORKSPACE_GROUP).toBe(settings.workspaces.addGroup);
  });

  it('says Move to Trash’s words, and what Trash keeps at each count', () => {
    const words = settings.trash;
    expect(WIKI_DANGER_ZONE).toBe(settings.sections[3]);
    expect(WIKI_TRASH_TITLE).toBe(words.title);
    expect(WIKI_TRASH_OPEN).toBe(words.open);
    expect(WIKI_TRASH_CONFIRM).toBe(words.confirm);
    expect(WIKI_TRASH_NOTE).toBe(words.note);
    expect(WIKI_TRASH_LEAVES).toBe(words.leaves);
    expect(WIKI_TRASH_KEPT).toBe(words.kept);
    expect(wikiTrashQuestion(words.question.name)).toBe(words.question.text);
    expect(wikiMovedToTrash(words.moved.name)).toBe(words.moved.text);
    expect(wikiTrashComesBack(words.comesBack.repository)).toBe(words.comesBack.text);
    expect(words.bodies.length).toBeGreaterThan(0);
    for (const body of words.bodies) expect(wikiTrashBody(body.entries, body.documents)).toBe(body.text);
  });

  it('says the ways to Trash and Trash’s own words, its rows in any time zone near the date', () => {
    const words = settings.trash;
    expect(WIKI_TRASH_OPEN_TRASH).toBe(words.openTrash);
    for (const count of words.counts) {
      expect(wikiTrashHolds(count.wikis)).toBe(count.settings);
      expect(wikiTrashHoldsWhenEmpty(count.wikis)).toBe(count.empty);
      expect(wikiTrashRowCount(count.wikis)).toBe(count.row);
    }
    expect(WIKI_TRASH_PAGE_TITLE).toBe(words.page.title);
    expect(WIKI_TRASH_PAGE_LEAD).toBe(words.page.lead);
    expect(WIKI_TRASH_PAGE_EMPTY).toBe(words.page.empty);
    expect(WIKI_TRASH_RESTORE).toBe(words.page.restore);
    expect(WIKI_TRASH_DELETE_PERMANENTLY).toBe(words.page.deletePermanently);
    expect(WIKI_TRASH_CLOSE).toBe(words.page.close);
    expect(wikiRestored(words.page.restored.name)).toBe(words.page.restored.text);
    // The fixture's instants are at noon UTC: the same day from UTC-11 to UTC+11, the host's +0800 and CI's UTC among them.
    for (const tz of ['UTC', 'Asia/Shanghai', 'America/Los_Angeles']) {
      for (const row of words.page.rows) expect(inTimeZone(tz, () => wikiTrashRowLine(row))).toBe(row.text);
    }
    expect(WIKI_TRASH_PURGE_QUESTION).toBe(words.page.purge.question);
    expect(WIKI_TRASH_PURGE_CONFIRM).toBe(words.page.purge.confirm);
    for (const body of words.page.purge.bodies) expect(wikiTrashPurgeBody(body.entries)).toBe(body.text);
  });

  it('titles the page and its sections in the order every client draws them', () => {
    expect(WIKI_SETTINGS_TITLE).toBe(settings.title);
    expect(WIKI_SETTINGS).toBe(settings.crumb);
    expect([...WIKI_SETTINGS_SECTIONS]).toEqual(settings.sections);
    expect(WIKI_REVIEW_MODE_HINT).toBe(settings.reviewModeHint);
    expect(WIKI_REVIEW_MODE_LEAD).toBe(settings.lead);
    expect(WIKI_MODE_DEFAULT).toBe(settings.defaultTag);
  });

  it('lists Manual, Tiered, Automatic — each with its one sentence, Automatic the default', () => {
    expect([...WIKI_MODE_ORDER]).toEqual(settings.modes.map((mode) => mode.mode));
    for (const mode of settings.modes) {
      expect(WIKI_MODE_LABELS[mode.mode]).toBe(mode.label);
      expect(WIKI_MODE_NOTES[mode.mode]).toBe(mode.note);
      expect(mode.mode === WIKI_DEFAULT_REVIEW_MODE).toBe(mode.default);
    }
    // The default the page tags is the one a new space is written with.
    expect(WIKI_DEFAULT_REVIEW_MODE).toBe(WIKI_DEFAULT_SPACE_SETTINGS.reviewMode);
  });

  it('says the spot check and the floors in the confirmed words, with the numbers the rules hold', () => {
    expect(WIKI_SPOT_CHECK).toBe(settings.spotCheck.title);
    expect(WIKI_SPOT_CHECK_NOTE).toBe(settings.spotCheck.note);
    expect(WIKI_FLOORS_LEAD).toBe(settings.floors.lead);
    expect(WIKI_FLOORS_NOTE).toBe(settings.floors.note);
    // A sentence quoting a number is only true while the rule is that number.
    expect(WIKI_SPOT_CHECK_NOTE).toContain(`1 in ${WIKI_SETTINGS_NUMBERS.automaticSpotCheckEvery} `);
    expect(WIKI_SETTINGS_NUMBERS.automaticSpotCheckEvery).toBe(WIKI_REVIEW_RULES.automaticSpotCheckEvery);
    expect(WIKI_SPOT_CHECK_NOTE).toContain(`the ${WIKI_LIMITS.pendingOpsPerSpace} waiting`);
    expect(WIKI_FLOORS_NOTE).toContain(`more than ${WIKI_REVIEW_RULES.breakerMaxChangedPercent}% of the wiki`);
    expect(WIKI_DAILY_LIMIT_NOTE).toContain(`at most ${WIKI_LIMITS.opsPerChangeset} changes`);
  });

  it('draws maintenance off, its Set up form and its buttons once it is on', () => {
    // The rows, the form's fields and the sentence under the card are wiki-server-execution.fixture.json's (wikiRuns.test.ts).
    const maintenance = settings.maintenance;
    expect(WIKI_MAINTENANCE_NAME).toBe(maintenance.name);
    expect(WIKI_OFF).toBe(maintenance.off);
    expect(WIKI_ON).toBe(maintenance.on);
    expect(WIKI_SET_UP).toBe(maintenance.setUp);
    expect(WIKI_SET_UP_TITLE).toBe(maintenance.form.title);
    expect(WIKI_RUNS_A_DAY).toBe(maintenance.form.unit);
    expect([WIKI_CANCEL, WIKI_TURN_ON, WIKI_SAVE]).toEqual([
      maintenance.form.cancel,
      maintenance.form.turnOn,
      maintenance.form.save,
    ]);
    expect([WIKI_MAINTENANCE_EDIT, WIKI_TURN_OFF]).toEqual([maintenance.edit, maintenance.turnOff]);
    // The form opens on the contract's defaults and bounds.
    expect(WIKI_DEFAULT_MAINTENANCE_SETTINGS.dailyRunLimit).toBe(maintenance.form.defaults.dailyRunLimit);
    expect(WIKI_MAINTENANCE_DAILY_RUN_LIMIT).toEqual({ min: maintenance.form.defaults.min, max: maintenance.form.defaults.max });
    for (const row of maintenance.runsADay) expect(wikiRunsADay(row.runs)).toBe(row.says);
    for (const row of maintenance.workspaceLabels) expect(wikiWorkspaceLabel(row.workspace)).toBe(row.says);
  });

  it('offers the look-back as the fixture does: from now on, some days, all history — 14 days by default', () => {
    const lookback = shared.settings.maintenance.form.lookback;
    expect([...WIKI_LOOKBACK_CHOICES]).toEqual(lookback.choices);
    expect(WIKI_LOOKBACK_CHOICES.map((choice) => wikiLookbackLabel(wikiLookbackDays(choice, lookback.defaultDays)))).toEqual(lookback.says);
    expect(WIKI_LOOKBACK_UNIT).toBe(lookback.unit);
    // The form opens on the contract's default and bounds.
    expect(WIKI_DEFAULT_MAINTENANCE_SETTINGS.lookbackDays).toBe(lookback.defaultDays);
    expect(WIKI_MAINTENANCE_LOOKBACK_DAYS).toEqual({ min: lookback.min, max: lookback.max });
    for (const row of shared.settings.maintenance.lookbacks) {
      expect(wikiLookbackLabel(row.days), String(row.days)).toBe(row.says);
      expect(wikiLookbackChoice(row.days), String(row.days)).toBe(row.choice);
      expect(wikiLookbackDaysOffered(row.days), String(row.days)).toBe(row.offered);
      // What the picker opens on writes back the setting it was read from.
      expect(wikiLookbackDays(wikiLookbackChoice(row.days), wikiLookbackDaysOffered(row.days)), String(row.days)).toBe(row.days);
    }
  });

  it('explains a mode the space switched back to on its own, and nothing the owner chose', () => {
    inTimeZone('UTC', () => {
      for (const row of settings.fallbacks) {
        const read = { ...WIKI_DEFAULT_SPACE_SETTINGS, ...row.settings } as WikiSpaceSettings;
        expect(wikiModeFallback(read), JSON.stringify(row.settings)).toBe(row.says);
      }
    });
  });
});

describe('an entry’s marks and the owner’s answers', () => {
  it('offers Confirm and Reject — and the bar — exactly where the fixture does', () => {
    for (const mark of shared.marks) {
      expect(wikiCanConfirm(mark.entry), mark.name).toBe(mark.confirm);
      expect(wikiEntryAnswerable(mark.entry), mark.name).toBe(mark.reject);
      expect(wikiMarkBanner(mark.entry), mark.name).toEqual(mark.banner);
      const whereUsed = mark.entry.status === 'active' && mark.entry.trust === 'unreviewed' ? WIKI_NOT_SENT_UNREVIEWED : null;
      expect(whereUsed, mark.name).toBe(mark.whereUsed);
    }
  });

  it('answers in Review’s words, the four reasons in Review’s order', () => {
    const answers = shared.answers;
    expect([WIKI_CONFIRM, WIKI_REVIEW_REJECT, WIKI_CONFIRMED, WIKI_REJECTED]).toEqual([
      answers.confirm,
      answers.reject,
      answers.confirmed,
      answers.rejected,
    ]);
    expect(WIKI_REJECT_REASONS.map((reason) => WIKI_REJECT_REASON_LABELS[reason])).toEqual(answers.reasons);
    expect(WIKI_REJECT_ON_RECORD).toBe(answers.foot);
  });

  it('says who checked it and who applied it, and nothing it cannot back', () => {
    for (const line of shared.checkedLines) {
      expect(wikiCheckedLine(line)).toBe(line.says);
    }
  });
});

describe('one run', () => {
  it('says what its read counts, groups its entries, and offers Revert exactly when the server says it can', () => {
    inTimeZone('UTC', () => {
      for (const run of shared.runs) {
        const summary = wikiRunSummary(run.view);
        expect(wikiIsRun(run.view), run.name).toBe(run.isRun);
        expect(wikiRunKicker(run.view.origin), run.name).toBe(run.kicker);
        expect(wikiAppliedChanges(summary.applied), run.name).toBe(run.title);
        expect(wikiRunWhen(run.view.createdAt), run.name).toBe(run.when);
        expect(wikiRunCounts(summary), run.name).toEqual(run.counts);
        expect(summary.added.map((row) => row.title), run.name).toEqual(run.added);
        expect(summary.amended.map((row) => row.title), run.name).toEqual(run.amended);
        expect(summary.reinforced.map((row) => row.title), run.name).toEqual(run.reinforced);
        const marks = Object.fromEntries(
          [...summary.added, ...summary.amended, ...summary.reinforced].map((row) => [row.title, row.trust]),
        );
        expect(marks, run.name).toEqual(run.marks);
        expect(summary.revertible, run.name).toBe(run.revertOffered);
        expect(summary.revertible ? wikiRevertBody(summary) : null, run.name).toBe(run.revert);
      }
    });
    // The case criterion 8 was missing: a run nothing of which waits in Review is read, and revertible.
    const settled = shared.runs.filter((run) => run.view.ops.every((op) => op.decision !== 'pending') && run.revertOffered);
    expect(settled.length).toBeGreaterThan(0);
  });

  it('asks before it reverts, in the confirmed words', () => {
    const dialog = shared.revertDialog;
    expect([WIKI_REVERT_TITLE, WIKI_REVERT_KEEPS, WIKI_REVERT_RUN_CONFIRM, WIKI_CANCEL]).toEqual([
      dialog.title,
      dialog.keeps,
      dialog.confirm,
      dialog.cancel,
    ]);
    expect([WIKI_REVERT_RUN, WIKI_VIEW_RUN, WIKI_OPEN_SESSION, WIKI_REVERTED]).toEqual([
      dialog.action,
      dialog.view,
      dialog.openSession,
      dialog.reverted,
    ]);
    expect([WIKI_RUN_ADDED, WIKI_RUN_AMENDED, WIKI_RUN_REINFORCED]).toEqual(dialog.groups);
  });

  it('folds every run into one row of Recently changed, at its newest change, by the changeset its items name', () => {
    for (const recent of shared.recent) {
      const rows = wikiRecentRows(recent.items);
      expect(
        rows.map((row) =>
          row.kind === 'run'
            ? { run: row.changesetId, origin: row.origin, at: row.at, items: row.items.map((item) => item.opId) }
            : { op: row.item.opId },
        ),
        recent.name,
      ).toEqual(recent.rows);
    }
  });
});

describe('a challenge', () => {
  it('names the anchors that broke in the server’s own words, and where they were checked', () => {
    for (const challenge of shared.challenges) {
      expect(wikiBrokenAnchors(challenge.anchors), challenge.name).toEqual(challenge.broken);
      const ref = wikiChallengeRef(challenge.anchors);
      expect(ref, challenge.name).toBe(challenge.ref);
      expect(ref ? wikiCheckedOnMain(ref) : null, challenge.name).toBe(challenge.checkedOn);
    }
  });

  it('is answered Keep, Amend… or Retire…, each with what it does to the entry, in the words every client shares', () => {
    expect([WIKI_RECONFIRM, WIKI_AMEND_ANSWER, WIKI_RETIRE_ANSWER]).toEqual(shared.challenge.answers);
    // The bare words head the After row's lines and name the Amend form and the Retire dialog's button.
    expect([WIKI_RECONFIRM, WIKI_AMEND, WIKI_RETIRE]).toEqual(['Keep', 'Amend', 'Retire']);
    expect([WIKI_CHALLENGE_AFTER_KEEP, WIKI_CHALLENGE_AFTER_AMEND, WIKI_CHALLENGE_AFTER_RETIRE]).toEqual([
      shared.challenge.after.keep,
      shared.challenge.after.amend,
      shared.challenge.after.retire,
    ]);
    expect(shared.challenge.after.label).toBe('After');
    expect(shared.challenge.after.retire).not.toContain('This cannot be undone.');
    expect(WIKI_RETIRE_NOTE).toBe(shared.challenge.retireNote);
    expect(WIKI_RETIRE_NOTE).not.toContain('This cannot be undone.');
    expect(wikiRevertBody({ revertAdds: 0, revertAmends: 0, revertRetires: 2, revertSupersedes: 1 })).toBe(
      'The 3 changes it applied are undone: 2 retired entries are restored and 1 superseded entry is restored. Restored entries return as unreviewed.',
    );
    expect(WIKI_CHALLENGE_WAITS).toBe(shared.challenge.waits);
    expect(WIKI_CHALLENGED).toBe(shared.challenge.challenged);
    expect(WIKI_AMEND_NOTE).toBe(shared.challenge.amendNote);
  });
});

describe('what a run settled about spot checks (reviewModes.spotChecks.settled)', () => {
  it('groups them with what it settled about challenges, each undoable alone while the server lists it', () => {
    const op = (id: string, seq: number, kind: 'amend' | 'retire', payload: Record<string, unknown>) => ({
      id, changesetId: 'run', seq, op: kind, entryId: `entry-${seq}`, baseRevision: 2, similar: [], tainted: false, decision: 'auto_applied',
      decisionReason: null, decisionNote: null, resultEntryId: `entry-${seq}`, resultRevision: kind === 'retire' ? null : 3, decidedAt: null,
      appliedByMode: 'automatic', spotCheck: false, verification: null,
      payload: { op: kind, entryId: `entry-${seq}`, baseRevision: 2, settlesSpotCheck: `card-${seq}`, trust: 'auto', ...payload },
    });
    const view = {
      id: 'run', spaceId: 'space-1', origin: 'maintenance', status: 'settled', appliedByMode: 'automatic', entries: [],
      counts: { applied: 2, auto: 0, unreviewed: 0, rejectedByCheck: 0, toReview: 0 }, revertible: true, revert: { adds: 0, amends: 1, retires: 1 },
      undoableOpIds: ['op-retire'], undoneOpIds: ['op-amend'],
      ops: [
        op('op-retire', 0, 'retire', { reason: 'Nothing in src/app.go says so.', before: { title: 'A', summary: 'what it said' } }),
        op('op-amend', 1, 'amend', { reason: 'It starts in main.', changes: { summary: 'new' }, before: { title: 'B', summary: 'old' } }),
      ],
    } as unknown as Parameters<typeof wikiRunSummary>[0];
    const summary = wikiRunSummary(view);
    expect(summary.amended).toEqual([]);
    expect(summary.settled.map((row) => [row.op.id, row.reason, row.before, row.undoable, row.undone])).toEqual([
      ['op-retire', 'Nothing in src/app.go says so.', ['what it said'], true, false],
      ['op-amend', 'It starts in main.', ['old'], false, true],
    ]);
  });
});
