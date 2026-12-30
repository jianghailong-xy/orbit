import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MAIN_CHECKOUT_ACTION_KINDS,
  MAIN_CHECKOUT_CARD_HANDLED_COPY,
  MAIN_CHECKOUT_CARD_HEALTH_LAG_SECONDS,
  MAIN_CHECKOUT_COMMITS_MAX,
  MAIN_CHECKOUT_FILE_LIMIT,
  MAIN_CHECKOUT_GIT_CAPABILITY,
  MAIN_CHECKOUT_GIT_IDENTITY_CAPABILITY,
  MAIN_CHECKOUT_IDENTITY_COPY,
  MAIN_CHECKOUT_LINK_ACTIONS,
  MAIN_CHECKOUT_NOTICE_KINDS,
  MAIN_CHECKOUT_REFUSAL_CODES,
  WORKTREE_ISOLATION_DIALOG_COPY,
  mainCheckoutBarStatus,
  mainCheckoutCardHandled,
  mainCheckoutCardHandledCopy,
  mainCheckoutCardSubtitle,
  mainCheckoutCardTitle,
  mainCheckoutCommitButton,
  mainCheckoutCopy,
  mainCheckoutDefaultCommitMessage,
  mainCheckoutDiscardBody,
  mainCheckoutDiscardButton,
  mainCheckoutDiscardTitle,
  mainCheckoutIdentityAnswered,
  mainCheckoutIdentityCopy,
  mainCheckoutIdentityFieldError,
  mainCheckoutIdentityNote,
  mainCheckoutMoveFiles,
  mainCheckoutMoveHint,
  mainCheckoutResultLine,
  mainCheckoutSaveAllAndClean,
  mainCheckoutReviewAndCommit,
  mainCheckoutTruncatedNote,
  worktreeIsolationDialogCopy,
  worktreeIsolationDirtyBody,
  worktreeIsolationOffBody,
  worktreeIsolationStuckBody,
  type MainCheckoutActionCommand,
  type MainCheckoutActionRequest,
  type MainCheckoutActionResult,
  type MainCheckoutCardHandled,
  type MainCheckoutChangedNotice,
  type MainCheckoutCurrent,
  type MainCheckoutFile,
  type MainCheckoutLineView,
  type MainCheckoutRepoHealth,
  type MainCheckoutRunnerRequest,
  type MainCheckoutSnapshot,
} from './mainCheckoutGit';
import * as shared from './index';
import { t as zh } from './i18n/generated/zh-Hans';

/**
 * Pins the main checkout Git contract (docs/main-checkout-git-contract.md). The codes, kinds and
 * capability here are also read by src/runner-go/main_checkout_types_test.go from the same fixture, and
 * every result line is the exact sentence the clients draw — board 03's sentences character for character.
 */

interface FixtureResult {
  name: string;
  onBoard: boolean;
  result: MainCheckoutActionResult;
  view: MainCheckoutLineView;
  lead: string;
  text: string;
  link?: { action: string; label: string };
}

const fixture = JSON.parse(readFileSync(path.join(__dirname, 'main-checkout-git.fixture.json'), 'utf8')) as {
  capability: string;
  fileLimit: number;
  actionKinds: string[];
  refusalCodes: string[];
  noticeKinds: Record<string, string>;
  snapshot: MainCheckoutSnapshot;
  commitsMax: number;
  truncatedSnapshot: MainCheckoutSnapshot;
  unpushedSnapshot: MainCheckoutSnapshot;
  snapshotRequest: Extract<MainCheckoutRunnerRequest, { op: 'snapshot' }>;
  fingerprints: Array<{ head?: string; files: MainCheckoutFile[]; fingerprint: string }>;
  heartbeatRepo: MainCheckoutRepoHealth;
  requests: MainCheckoutActionRequest[];
  command: MainCheckoutActionCommand;
  changedNotice: MainCheckoutChangedNotice;
  results: FixtureResult[];
  defaultCommitMessages: { cases: Array<{ files: MainCheckoutFile[]; message: string }> };
  cardHandled: {
    copy: Record<string, string>;
    healthLagSeconds: number;
    cases: Array<{
      name: string;
      results: MainCheckoutActionResult[];
      current: MainCheckoutCurrent | null;
      cardAgeSeconds: number | null;
      handled: MainCheckoutCardHandled | null;
    }>;
  };
};

/** The fingerprint definition, written out here and in the Go test — never in product code, which is the
 *  runner's alone. */
function fingerprint(head: string | undefined, files: MainCheckoutFile[]): string {
  const sorted = [...files].sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
  const parts: Buffer[] = [Buffer.from(`mc1\nhead ${head ?? '-'}\n`)];
  for (const f of sorted) parts.push(Buffer.from(`${f.status} ${f.contentHash} ${f.path}\0`));
  return `mc1:${head ?? '-'}:${createHash('sha256').update(Buffer.concat(parts)).digest('hex')}`;
}

describe('main checkout Git contract', () => {
  it('names the capability, kinds, codes and notice kinds the fixture holds', () => {
    expect(MAIN_CHECKOUT_GIT_CAPABILITY).toBe('main-checkout-git/v1');
    expect(fixture.capability).toBe(MAIN_CHECKOUT_GIT_CAPABILITY);
    expect(fixture.fileLimit).toBe(MAIN_CHECKOUT_FILE_LIMIT);
    expect(fixture.actionKinds).toEqual([...MAIN_CHECKOUT_ACTION_KINDS]);
    expect(fixture.refusalCodes).toEqual([...MAIN_CHECKOUT_REFUSAL_CODES]);
    expect(fixture.noticeKinds).toEqual(MAIN_CHECKOUT_NOTICE_KINDS);
    expect(MAIN_CHECKOUT_NOTICE_KINDS.changed).not.toBe('shared-checkout-dirty');
  });

  it('is exported from the package root', () => {
    expect(shared.MAIN_CHECKOUT_GIT_CAPABILITY).toBe(MAIN_CHECKOUT_GIT_CAPABILITY);
    expect(shared.mainCheckoutResultLine).toBe(mainCheckoutResultLine);
  });

  it('defines the fingerprint over HEAD and every file, paths in UTF-8 byte order', () => {
    for (const v of fixture.fingerprints) expect(fingerprint(v.head, v.files)).toBe(v.fingerprint);
    expect(fixture.snapshot.fingerprint).toBe(fingerprint(fixture.snapshot.head, fixture.snapshot.files));
    // U+FF5E sorts before an astral character in UTF-8, after it in UTF-16: the order is bytes.
    const paths = fixture.snapshot.files.map((f) => f.path);
    expect(paths.indexOf('docs/～.md')).toBeLessThan(paths.indexOf('docs/\u{1F600}.md'));
    // Order of the input does not matter; content and status do.
    const files = fixture.snapshot.files;
    const head = fixture.snapshot.head;
    expect(fingerprint(head, [...files].reverse())).toBe(fixture.snapshot.fingerprint);
    const edited = files.map((f, i) => (i === 0 ? { ...f, contentHash: '0'.repeat(40) } : f));
    expect(fingerprint(head, edited)).not.toBe(fixture.snapshot.fingerprint);
    expect(fingerprint('0'.repeat(40), files)).not.toBe(fixture.snapshot.fingerprint);
    expect(fixture.snapshot.fingerprint.startsWith(`mc1:${head}:`)).toBe(true);
  });

  it('lists the commits not pushed on the snapshot, and reads one of them by sha', () => {
    expect(MAIN_CHECKOUT_COMMITS_MAX).toBe(20);
    expect(fixture.commitsMax).toBe(MAIN_CHECKOUT_COMMITS_MAX);
    const { commits, commitsTruncated, ahead, fingerprint: fp, head } = fixture.unpushedSnapshot;
    expect(commits![0].sha).toBe(head);
    expect(commits!.map((c) => Date.parse(c.committedAt))).toEqual(
      commits!.map((c) => Date.parse(c.committedAt)).sort((a, b) => b - a),
    );
    expect(commitsTruncated).toBe(true);
    expect(ahead).toBeGreaterThan(MAIN_CHECKOUT_COMMITS_MAX);
    expect(fingerprint(head, [])).toBe(fp);
    expect(fixture.snapshotRequest.commit).toBe(commits![0].sha);
    expect(fixture.snapshot.commits).toBeUndefined();
  });

  it('keeps the heartbeat to counts and the fingerprint', () => {
    expect(Object.keys(fixture.heartbeatRepo).sort()).toEqual(
      ['agentIds', 'ahead', 'behind', 'branch', 'fileCount', 'fingerprint', 'head', 'paths', 'root', 'state', 'truncated', 'upstream'],
    );
    expect(JSON.stringify(fixture.heartbeatRepo)).not.toMatch(/@@|contentHash|patch/);
  });

  it('has one request example per action kind, with only that kind’s fields', () => {
    expect(fixture.requests.map((r) => r.kind)).toEqual([...MAIN_CHECKOUT_ACTION_KINDS]);
    const fields = (r: MainCheckoutActionRequest) => Object.keys(r).sort();
    const base = ['fingerprint', 'kind', 'requestId', 'root'];
    const [move, commit, push, rescue, discard, setIdentity] = fixture.requests;
    expect(fields(move)).toEqual([...base, 'files', 'targetSessionId'].sort());
    expect(fields(commit)).toEqual([...base, 'files', 'message'].sort());
    expect(fields(push)).toEqual(base);
    expect(fields(rescue)).toEqual(base);
    expect(fields(discard)).toEqual([...base, 'files'].sort());
    expect(fields(setIdentity)).toEqual([...base, 'email', 'name'].sort());
    expect(Date.parse(fixture.command.expiresAt)).toBeGreaterThan(Date.parse(fixture.command.requestedAt));
  });

  it('writes every refusal code’s line, and board 03’s sentences exactly', () => {
    const covered = new Set(fixture.results.map((r) => r.result.code).filter(Boolean));
    expect([...covered].sort()).toEqual([...MAIN_CHECKOUT_REFUSAL_CODES].sort());
    expect(new Set(fixture.results.filter((r) => r.result.status === 'done').map((r) => r.result.kind))).toEqual(
      new Set(MAIN_CHECKOUT_ACTION_KINDS),
    );
    for (const r of fixture.results) {
      const got = mainCheckoutResultLine(r.result, r.view);
      expect(got.text, r.name).toBe(r.text);
      expect(got.lead, r.name).toBe(r.lead);
      expect(got.text.startsWith(got.lead), r.name).toBe(true);
      expect(got.link, r.name).toEqual(r.link);
      if (got.link) expect(MAIN_CHECKOUT_LINK_ACTIONS).toContain(got.link.action);
      expect(got.text).not.toMatch(/undefined|NaN/);
    }
    expect(fixture.results.filter((r) => r.onBoard).map((r) => r.text)).toEqual([
      'Moved 3 files into this worktree. The main checkout is clean again. A copy of what it held is on orbit/rescue-5f2c1a9.',
      'Committed 3 files to main in the main checkout as 8d41e0c “Add retry backoff”. Not pushed yet. This session\'s branch is unchanged.',
      'Pushed main to origin (62325fb..8d41e0c).',
      'Saved 3 files to orbit/rescue-5f2c1a9 and returned the main checkout to 62325fb. Ignored files were left alone.',
      'Nothing moved: the main checkout changed since you looked (src/api/retry.ts).',
      'Nothing moved: src/api/client.ts is also changed in this worktree, in the same lines. Commit it to main or save it to a rescue branch instead, or ask the agent to combine them.',
      'Push rejected: origin/main has 2 commits the main checkout doesn\'t. Nothing was changed, and Orbit never force-pushes.',
      'Push failed: the runner\'s git couldn\'t authenticate to origin (“Permission denied (publickey)”). Your commit is still in the main checkout.',
      'Can\'t commit right now: the main checkout is in the middle of a rebase.',
      'Waiting for the runner — orbit-hpc hasn\'t checked in for 3 min. Nothing has been changed; this runs when it\'s back, or you can cancel.',
    ]);
  });

  it('says where a move went, what stayed behind, and leaves the branch sentence out of a Shared session', () => {
    const move = fixture.results.find((r) => r.name === 'move done')!.result;
    expect(mainCheckoutResultLine({ ...move, targetSessionId: 'sess-2' }, { sessionId: 'sess-1', targetTitle: 'Bump eslint to 9' }).lead)
      .toBe('Moved 3 files into the worktree of “Bump eslint to 9”.');
    expect(mainCheckoutResultLine({ ...move, remaining: 1 }, { sessionId: 'sess-1' }).text)
      .toContain('The main checkout still has 1 other uncommitted file.');
    const commit = fixture.results.find((r) => r.name === 'commit done')!.result;
    expect(mainCheckoutResultLine(commit, { isolated: false }).text)
      .toBe('Committed 3 files to main in the main checkout as 8d41e0c “Add retry backoff”. Not pushed yet.');
    const push = fixture.results.find((r) => r.name === 'push done')!.result;
    expect(mainCheckoutResultLine({ ...push, remoteBefore: undefined }).text).toBe('Pushed main to origin as a new branch (8d41e0c).');
  });

  it('draws board 01, 02 and 04 copy', () => {
    const n = fixture.changedNotice;
    expect(mainCheckoutCardTitle(n.fileCount, n.truncated)).toBe('3 files changed in the main checkout during this turn');
    expect(mainCheckoutCardSubtitle(n.root, n.branch)).toBe(
      "/root/orbit on main, outside this session's worktree. Orbit saw them appear; it can't tell who wrote them.",
    );
    expect(n.notice).toBe(`${mainCheckoutCardTitle(n.fileCount, n.truncated)} ${mainCheckoutCardSubtitle(n.root, n.branch)}`);
    expect(mainCheckoutCardTitle(200, true)).toBe('At least 200 files changed in the main checkout during this turn');
    expect(mainCheckoutTruncatedNote()).toBe('Orbit stopped counting at 200 files.');
    expect(mainCheckoutMoveHint('orbit/fix-retry-backoff')).toBe(
      'Copies them onto orbit/fix-retry-backoff, then clears them from the main checkout. A recovery branch is saved first.',
    );
    expect(mainCheckoutReviewAndCommit('main')).toBe('Review and commit to main…');
    expect(mainCheckoutBarStatus(3, 0)).toBe('3 uncommitted files');
    expect(mainCheckoutBarStatus(0, 1)).toBe('Clean · 1 commit not pushed');
    expect(mainCheckoutCommitButton(3, 'main')).toBe('Commit 3 files to main');
    expect(worktreeIsolationDirtyBody('/root/orbit', 3, 'main', fixture.snapshot.head!)).toBe(
      "The main checkout /root/orbit has 3 uncommitted files. New sessions start from the last commit on main (62325fb), so they won't see those files.",
    );
    expect(worktreeIsolationStuckBody('/root/orbit', 'rebase')).toBe(
      "The main checkout /root/orbit is stuck in a rebase — new sessions can be created, but merges stay blocked until it's cleaned up.",
    );
    expect(worktreeIsolationOffBody('/root/orbit', 2)).toBe(
      'New sessions will work directly in /root/orbit. The 2 sessions with unmerged worktrees keep them — merge or discard them from each session as before.',
    );
    expect(WORKTREE_ISOLATION_DIALOG_COPY.unchanged).toBe(
      'Nothing in the checkout is changed. Sessions already running keep working in the main checkout until they end.',
    );
  });

  it('says a missing git identity in plain English, naming the repository and runner, for every action that commits', () => {
    expect(MAIN_CHECKOUT_GIT_IDENTITY_CAPABILITY).toBe('git-identity/v1');
    const missing = fixture.results.filter((r) => r.result.code === 'GIT_IDENTITY_MISSING');
    expect(missing.map((r) => r.result.kind).sort()).toEqual(['commit', 'discard', 'move', 'rescue']);
    for (const r of missing) {
      const { text, tone, link } = mainCheckoutResultLine(r.result, r.view);
      expect(tone, r.name).toBe('refused');
      expect(link, r.name).toBeUndefined();
      expect(text, r.name).toContain(r.result.root);
      expect(text, r.name).toContain(r.result.runnerName!);
      expect(text, r.name).toContain('Nothing was changed.');
      expect(text, r.name).not.toMatch(/identity unknown/i);
    }
    expect(missing.find((r) => r.result.kind === 'move')!.text).toBe(
      "Nothing moved: git on orbit-hpc has no name or email for /root/orbit, so Orbit couldn't save a rescue branch. " +
        'Nothing was changed. Add a name and email to continue.',
    );
    // Without the runner's name the line still reads.
    const { runnerName: _, ...anonymous } = missing[0].result;
    expect(mainCheckoutResultLine(anonymous).text).toContain('git on the runner has no name or email for /root/orbit');
  });

  it('writes set_identity\'s lines, and asks for a name and email of one non-blank line each', () => {
    const done = fixture.results.find((r) => r.name === 'set_identity done')!;
    expect(done.text).toBe("Saved the git name and email for /root/orbit on orbit-hpc to that repository's .git/config only.");
    const refused = fixture.results.find((r) => r.name === 'set_identity ACTION_FAILED')!;
    expect(refused.text).toBe(
      'Nothing set: git couldn\'t set the name and email (“the git email must be one line”). The main checkout was left as it was.',
    );
    expect(MAIN_CHECKOUT_IDENTITY_COPY).toEqual({ name: 'Name', email: 'Email', submit: 'Save and try again', saving: 'Saving…' });
    expect(mainCheckoutIdentityNote('/root/orbit')).toBe(
      'Saved as user.name and user.email in /root/orbit/.git/config only, not your global git config.',
    );
    expect(mainCheckoutIdentityFieldError('name', 'Ada Lovelace')).toBeNull();
    expect(mainCheckoutIdentityFieldError('email', 'ada@example.com')).toBeNull();
    expect(mainCheckoutIdentityFieldError('name', '  ')).toBe('Enter a name.');
    expect(mainCheckoutIdentityFieldError('email', '')).toBe('Enter an email.');
    expect(mainCheckoutIdentityFieldError('name', 'Ada\nLovelace')).toBe('The name must be one line.');
    expect(mainCheckoutIdentityFieldError('email', 'ada@example.com\r')).toBe('The email must be one line.');
    const refusal = fixture.results.find((r) => r.name === 'GIT_IDENTITY_MISSING commit')!.result;
    expect(refusal.identityName).toBe('Ada Lovelace');
    expect(mainCheckoutIdentityAnswered(refusal, [])).toBe(false);
    expect(mainCheckoutIdentityAnswered(refusal, [refused.result])).toBe(false);
    expect(mainCheckoutIdentityAnswered(refusal, [{ ...done.result, root: '/elsewhere' }])).toBe(false);
    expect(mainCheckoutIdentityAnswered(refusal, [done.result])).toBe(true);
  });

  it('names a commit after its files', () => {
    for (const c of fixture.defaultCommitMessages.cases) expect(mainCheckoutDefaultCommitMessage(c.files)).toBe(c.message);
  });

  it("names the ⋯ menu's Move by the chosen files and its Save by every file", () => {
    expect(mainCheckoutMoveFiles(2)).toBe('Move 2 files to a worktree');
    expect(mainCheckoutMoveFiles(1)).toBe('Move 1 file to a worktree');
    expect(mainCheckoutMoveFiles(0)).toBe('Move to a worktree');
    expect(mainCheckoutSaveAllAndClean(3, false)).toBe('Save all 3 files to a rescue branch and clean');
    expect(mainCheckoutSaveAllAndClean(1, false)).toBe('Save 1 file to a rescue branch and clean');
    expect(mainCheckoutSaveAllAndClean(200, true)).toBe('Save to a rescue branch and clean');
  });

  it('asks before a discard, saying where the copy goes', () => {
    expect(mainCheckoutDiscardButton(2)).toBe('Discard 2 files');
    expect(mainCheckoutDiscardTitle(1)).toBe('Discard 1 file?');
    expect(mainCheckoutDiscardBody(2, 'main')).toBe(
      'They go back to the last commit on main; new files are deleted. A copy of the main checkout is saved on orbit/rescue-… first.',
    );
  });

  it('retires a card once its changes were moved, saved or are gone, and only then', () => {
    expect(fixture.cardHandled.copy).toEqual(MAIN_CHECKOUT_CARD_HANDLED_COPY);
    expect(fixture.cardHandled.healthLagSeconds).toBe(MAIN_CHECKOUT_CARD_HEALTH_LAG_SECONDS);
    for (const c of fixture.cardHandled.cases) {
      expect(mainCheckoutCardHandled(fixture.changedNotice, c.results, c.current, c.cardAgeSeconds), c.name).toBe(c.handled);
    }
    expect(mainCheckoutCardHandled(fixture.changedNotice, [], fixture.heartbeatRepo, 600)).toBeNull();
    expect(mainCheckoutCardHandled(fixture.changedNotice, [], fixture.snapshot, 600)).toBeNull();
  });
});

describe('the main checkout’s words in Chinese', () => {
  it('says every table in Chinese, with the same fields', () => {
    for (const copy of [mainCheckoutCopy, mainCheckoutIdentityCopy, mainCheckoutCardHandledCopy, worktreeIsolationDialogCopy]) {
      const chinese = Object.entries(copy(zh));
      expect(chinese.map(([field]) => field)).toEqual(Object.keys(copy()));
      for (const [field, words] of chinese) if (typeof words === 'string') expect(words, field).toMatch(/\p{Script=Han}/u);
    }
  });

  it('says a move, a title and a button, and keeps the commit message it writes to the repository in English', () => {
    const line = mainCheckoutResultLine({
      requestId: 'r1', kind: 'move', status: 'done', root: '/r', finishedAt: '2026-11-12T00:00:00Z', fileCount: 3, remaining: 0,
      rescueBranch: 'orbit/rescue-1', targetSessionId: 's',
    }, { sessionId: 's', isolated: true }, zh);
    expect(line.text).toMatch(/3 个文件/u);
    expect(line.text.replace('orbit/rescue-1', '')).not.toMatch(/[A-Za-z]/u);
    expect(mainCheckoutCommitButton(2, 'main', zh)).toMatch(/2 个文件/u);
    expect(mainCheckoutDiscardTitle(1, zh)).toMatch(/1 个文件/u);
  });
});
