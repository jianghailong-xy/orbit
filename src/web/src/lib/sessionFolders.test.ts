import { describe, expect, it } from 'vitest';
import type { SessionMoveTarget, SessionMoveTargets } from '@orbit/shared';
import { ApiError, type SessionFolder } from '../api';
import {
  FOLDER_COPY,
  filedListPage,
  folderNameDraft,
  folderNameFailure,
  foldersByName,
  listShowsFolders,
  moveConfirmParagraphs,
  moveConfirmTitle,
  moveFailureText,
  moveTargetFolders,
  moveTargetFooter,
  moveTargetRows,
  movedToFolderToast,
  orderedFolders,
  placedByOwnFiling,
  sessionFolderListing,
  sessionsInFolder,
} from './sessionFolders';

type Row = { id: string; folderId?: string | null; needsYou?: boolean; motion?: 'spinner' | 'pulse' | null };

const folder = (id: string, name: string, pinnedAt: string | null = null): SessionFolder => ({
  id,
  workspaceId: 'w1',
  name,
  pinnedAt,
});
const readings = {
  needsYou: (s: Row) => !!s.needsYou,
  motion: (s: Row) => s.motion ?? null,
};

describe('filedListPage: where a conversation opened by its address puts the list', () => {
  const folderId = '3570Fq1KjD23YPzNo1dbN';
  it('is the folder it is filed in', () => {
    expect(filedListPage({ runSource: 'MANUAL', folderId })).toBe(folderId);
  });
  it('is the workspace\'s own list for a scheduled run, even if filed', () => {
    expect(filedListPage({ runSource: 'SCHEDULE', folderId })).toBeNull();
  });
  it('is the workspace\'s own list for a session in no folder', () => {
    expect(filedListPage({ runSource: 'MANUAL', folderId: null })).toBeNull();
    expect(filedListPage({})).toBeNull();
  });
  it('never throws on an id it cannot read, since the splash calls it while it renders', () => {
    expect(filedListPage({ folderId: 'not-an-id' })).toBe('not-an-id');
  });
});

describe('placedByOwnFiling', () => {
  it('holds for a session in no project, a coordinator and a landing', () => {
    expect(placedByOwnFiling({})).toBe(true);
    expect(placedByOwnFiling({ projectMembership: null })).toBe(true);
    expect(placedByOwnFiling({ projectMembership: { role: 'COORDINATOR' } })).toBe(true);
    expect(placedByOwnFiling({ projectMembership: { role: 'LANDING' } })).toBe(true);
  });
  it('does not hold for a project member, which goes where its coordinator is', () => {
    expect(placedByOwnFiling({ projectMembership: { role: 'MEMBER' } })).toBe(false);
  });
});

describe('listShowsFolders', () => {
  it('shows folders in Open and Completed, never in Trash or under a tag', () => {
    expect(listShowsFolders('open', false)).toBe(true);
    expect(listShowsFolders('completed', false)).toBe(true);
    expect(listShowsFolders('trash', false)).toBe(false);
    expect(listShowsFolders('open', true)).toBe(false);
  });
});

describe('foldersByName', () => {
  it('orders names as Finder does: case-insensitive, digits by value, id settles a tie', () => {
    const sorted = foldersByName([
      folder('c', 'Sprint 10'),
      folder('b', 'sprint 2'),
      folder('z', 'Bugs'),
      folder('a', 'bugs'),
    ]);
    expect(sorted.map((f) => f.id)).toEqual(['a', 'z', 'b', 'c']);
  });
});

describe('orderedFolders', () => {
  it('floats pinned folders above unpinned folders, each group sorted by name', () => {
    const sorted = orderedFolders([
      folder('a', 'Alpha'),
      folder('w', 'Wiki', '2026-12-11T08:00:00Z'),
      folder('b', 'Beta'),
      folder('i', 'iOS', '2026-12-10T08:00:00Z'),
    ]);
    expect(sorted.map((f) => f.name)).toEqual(['iOS', 'Wiki', 'Alpha', 'Beta']);
  });
});

describe('sessionFolderListing', () => {
  const folders = [folder('f2', 'Wiki'), folder('f1', 'Release'), folder('f3', 'Empty')];
  const sessions: Row[] = [
    { id: 's1', folderId: 'f1', needsYou: true },
    { id: 's2', folderId: null },
    { id: 's3', folderId: 'f1', motion: 'spinner' },
    { id: 's4', folderId: 'f2', motion: 'pulse' },
    { id: 's5', folderId: 'gone' },
  ];

  it('puts folders on top by name and keeps every other session, a deleted folder’s too, in the list', () => {
    const listing = sessionFolderListing(sessions, folders, { view: 'open', byTag: false, ...readings });
    expect(listing.folders.map((r) => [r.folder.name, r.sessionCount])).toEqual([
      ['Empty', 0],
      ['Release', 2],
      ['Wiki', 1],
    ]);
    expect(listing.sessions.map((s) => s.id)).toEqual(['s2', 's5']);
  });

  it('reports for the sessions inside: who waits on you, and what is moving', () => {
    const [, release, wiki] = sessionFolderListing(sessions, folders, { view: 'open', byTag: false, ...readings }).folders;
    expect(release).toMatchObject({ needsYou: 1, running: true });
    // A background job in flight runs the folder too: no separate, quieter mark.
    expect(wiki).toMatchObject({ needsYou: 0, running: true });
  });

  it('waits where a full runner holds a session inside, read from the list\'s own reading, and never offline', () => {
    const held = (s: Row) => s.id === 's1';
    const [empty, release] = sessionFolderListing(sessions, folders, { view: 'open', byTag: false, ...readings, waiting: held }).folders;
    expect([empty.waiting, release.waiting]).toEqual([false, true]);
    // Without the reading no folder waits; with the Runner offline none does either.
    expect(sessionFolderListing(sessions, folders, { view: 'open', byTag: false, ...readings }).folders.some((r) => r.waiting)).toBe(false);
    expect(sessionFolderListing(sessions, folders, { view: 'open', byTag: false, runnerOffline: true, ...readings, waiting: held })
      .folders.some((r) => r.waiting)).toBe(false);
  });

  it('shows a queued clock when any session inside has a queued turn, never with the Runner offline', () => {
    const queued = (s: Row) => s.id === 's4';
    const [empty, release, wiki] = sessionFolderListing(sessions, folders, { view: 'open', byTag: false, ...readings, queued }).folders;
    expect([empty.queued, release.queued, wiki.queued]).toEqual([false, false, true]);
    // Without the reading none is queued; with the Runner offline none shows the clock either.
    expect(sessionFolderListing(sessions, folders, { view: 'open', byTag: false, ...readings }).folders.some((r) => r.queued)).toBe(false);
    expect(sessionFolderListing(sessions, folders, { view: 'open', byTag: false, runnerOffline: true, ...readings, queued })
      .folders.some((r) => r.queued)).toBe(false);
  });

  it('draws no activity while the Runner is offline, but still counts who waits on you', () => {
    const [, release, wiki] = sessionFolderListing(sessions, folders, {
      view: 'open',
      byTag: false,
      runnerOffline: true,
      ...readings,
    }).folders;
    expect(release).toMatchObject({ needsYou: 1, running: false });
    expect(wiki).toMatchObject({ running: false });
  });

  it('shows only the folders a completed session is in on Completed', () => {
    const listing = sessionFolderListing(sessions, folders, { view: 'completed', byTag: false, ...readings });
    expect(listing.folders.map((r) => r.folder.name)).toEqual(['Release', 'Wiki']);
  });

  it('stays flat in Trash and under a tag', () => {
    for (const opts of [{ view: 'trash' as const, byTag: false }, { view: 'open' as const, byTag: true }]) {
      const listing = sessionFolderListing(sessions, folders, { ...opts, ...readings });
      expect(listing.folders).toEqual([]);
      expect(listing.sessions).toHaveLength(sessions.length);
    }
  });

  it('lists a folder’s own sessions on its page, in the list’s order', () => {
    expect(sessionsInFolder(sessions, 'f1').map((s) => s.id)).toEqual(['s1', 's3']);
  });
});

describe('folder names and failures', () => {
  it('trims a name and ignores one of spaces alone', () => {
    expect(folderNameDraft('  Notes ')).toBe('Notes');
    expect(folderNameDraft('   ')).toBeNull();
  });

  it('says a taken name in so many words, anything else in the server’s', () => {
    const taken = new ApiError('a folder with that name already exists in this workspace', 409);
    expect(folderNameFailure(taken, 'Release', 'orbit', 'renamed')).toBe(
      'There’s already a folder named “Release” in orbit. Choose another name.',
    );
    expect(folderNameFailure(new ApiError('workspace not found', 403), 'X', 'orbit', 'created')).toBe(
      'The folder couldn’t be created: workspace not found.',
    );
  });

  it('confirms a delete without a count', () => {
    expect(FOLDER_COPY.deleteTitle('Release')).toBe('Delete “Release”?');
    expect(FOLDER_COPY.deleteMessage).toBe('Its sessions move back to the list. No session is deleted.');
  });

  it('names where a session went, or the folder it left', () => {
    expect(movedToFolderToast({ name: 'Release' }, null)).toBe('Moved to “Release”');
    expect(movedToFolderToast(null, { name: 'Wiki' })).toBe('Moved out of “Wiki”');
    expect(movedToFolderToast(null, null)).toBe('Moved out of its folder');
  });
});

const target = (over: Partial<SessionMoveTarget> = {}): SessionMoveTarget => ({
  workspaceId: 'w2',
  name: 'wikova-develop',
  provider: 'codex',
  runnerId: 'r1',
  runnerName: 'wikova',
  runnerOnline: true,
  workDir: '/srv/wikova-develop',
  reason: null,
  conversation: 'continues',
  folders: [],
  startsCoordinator: false,
  ...over,
});

const answer = (over: Partial<SessionMoveTargets> = {}): SessionMoveTargets => ({
  workspaceId: 'w1',
  folderId: null,
  folders: [],
  reason: null,
  needsEnd: false,
  branch: null,
  changedFiles: 0,
  unmergedFiles: 0,
  mergeTarget: null,
  coordinates: null,
  targets: [target()],
  ...over,
});

const providerName = (slug: string) => (slug === 'codex' ? 'Codex' : 'Claude');

describe('moveTargetRows', () => {
  it('opens a workspace the session can go to and names its provider and runner', () => {
    expect(moveTargetRows(answer(), providerName)).toEqual([
      { target: target(), enabled: true, detail: 'Codex · wikova' },
    ]);
  });

  it('greys a workspace with the server’s reason, and every row when the session can’t move', () => {
    const blocked = target({ reason: 'Update HPC to move sessions here' });
    expect(moveTargetRows(answer({ targets: [blocked] }), providerName)[0]).toMatchObject({
      enabled: false,
      detail: 'Update HPC to move sessions here',
    });
    expect(moveTargetRows(answer({ reason: 'Stop the session first.' }), providerName)[0].enabled).toBe(false);
  });

  it('keeps an offline runner open', () => {
    expect(moveTargetRows(answer({ targets: [target({ runnerOnline: false })] }), providerName)[0].enabled).toBe(true);
  });
});

describe('a workspace step', () => {
  it('lists the server’s folders with the ones made since, by name, once each', () => {
    const t = target({ folders: [{ id: 'b', name: 'Infra', sessionCount: 3 }, { id: 'a', name: 'Bugs', sessionCount: 12 }] });
    const made = [{ id: 'c', name: 'Cleanup', sessionCount: 0 }, { id: 'a', name: 'Bugs', sessionCount: 0 }];
    expect(moveTargetFolders(t, made).map((f) => f.name)).toEqual(['Bugs', 'Cleanup', 'Infra']);
  });

  it('says how the conversation comes along and where the agent works', () => {
    expect(moveTargetFooter(target())).toBe(
      'Same runner (wikova). The conversation carries over as it is. The agent works in /srv/wikova-develop from your next message.',
    );
    expect(moveTargetFooter(target({ conversation: 'rebuilt', runnerName: 'HPC', workDir: null, runnerOnline: false }))).toBe(
      'Another runner (HPC). The conversation is rebuilt from Orbit’s record, its earlier parts summarized if it is long. HPC is offline: your next message waits for it.',
    );
    expect(moveTargetFooter(target({ conversation: 'handedOver' }))).toBe(
      'It runs on wikova. The agent starts a new conversation with Orbit’s record of this one. The agent works in /srv/wikova-develop from your next message.',
    );
  });
});

describe('the confirmation', () => {
  it('names unmerged changes and a rebuilt conversation, and says nothing of the server letting an idle session go', () => {
    const a = answer({ needsEnd: true, branch: 'orbit/review-import-3fa21c', changedFiles: 4, unmergedFiles: 3, mergeTarget: 'main' });
    expect(moveConfirmParagraphs(a, target({ conversation: 'rebuilt' }), 'orbit')).toEqual([
      'The conversation moves with it. Your next message continues it in wikova-develop.',
      'The agent keeps the messages but not most tool output. If the conversation is long, its earlier parts are summarized.',
      '3 changed files aren’t merged into main yet. They stay on branch orbit/review-import-3fa21c in orbit.',
    ]);
  });

  it('says what the agent keeps when its engine starts a new conversation', () => {
    expect(moveConfirmParagraphs(answer(), target({ conversation: 'handedOver' }), 'orbit')).toEqual([
      'The conversation moves with it. Your next message continues it in wikova-develop.',
      'The agent starts a new conversation with Orbit’s record of this one: the messages, and one line per tool call. If the record is long, its earlier parts are summarized.',
    ]);
  });

  it('says one unmerged file in the singular, and merged changes plainly', () => {
    const one = answer({ branch: 'b', changedFiles: 2, unmergedFiles: 1 });
    expect(moveConfirmParagraphs(one, target(), 'orbit')[1]).toBe(
      '1 changed file isn’t merged into main yet. It stays on branch b in orbit.',
    );
    const merged = answer({ branch: 'b', changedFiles: 2, unmergedFiles: 0 });
    expect(moveConfirmParagraphs(merged, target(), 'orbit')[1]).toBe('Changes made so far stay on branch b in orbit.');
  });

  it('shows only the reason, preserving the server’s words and punctuation', () => {
    expect(moveFailureText(new ApiError('Stop the session first.', 409))).toBe('Stop the session first.');
    expect(moveFailureText(new ApiError('Bad Gateway', 502))).toBe('Bad Gateway');
    expect(moveFailureText(new ApiError('Permission denied.', 403))).toBe('Permission denied.');
    expect(moveFailureText(new Error('The connection dropped.'))).toBe('The connection dropped.');
    expect(moveFailureText(null)).toBe('something went wrong');
  });
});

describe('a project’s coordinator in the Move panel', () => {
  const coordinates = { projectId: 'p1', title: 'Session list redesign' };

  it('says the project goes with it, and where Orbit’s updates wait once a held coordinator is let go', () => {
    const a = answer({ coordinates, needsEnd: true, branch: 'b', changedFiles: 3, unmergedFiles: 3, mergeTarget: 'main' });
    expect(moveConfirmTitle(target({ name: 'orbit-prod' }), a)).toBe('Move the coordinator to orbit-prod?');
    expect(moveConfirmTitle(target({ name: 'orbit-prod' }), answer())).toBe('Move to orbit-prod?');
    expect(moveConfirmParagraphs(a, target({ name: 'orbit-prod' }), 'orbit')).toEqual([
      'The conversation moves with it. Your next message continues it in orbit-prod.',
      'Session list redesign is coordinated from orbit-prod from now on, and its row moves to orbit-prod’s list. Its tasks keep running where they are.',
      '3 changed files aren’t merged into main yet. They stay on branch b in orbit.',
      'Until you message it again, Orbit’s updates for the project wait on the project page.',
    ]);
    // One already released has nothing to add.
    expect(moveConfirmParagraphs({ ...a, needsEnd: false }, target({ name: 'orbit-prod' }), 'orbit')).toHaveLength(3);
  });
});
