// @vitest-environment jsdom
import { Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account } from '../lib/accounts';
import type { WikiSpaceWithUsage } from '../lib/wiki';
import { acme, clear, drawIn, OWN } from '../test/teamAccount';
import { WikiPage } from './WikiPage';

/** Where the Wiki says which account it is: beside the front page's title, and by a wiki's name in its head and its side column. */

const SPACE: WikiSpaceWithUsage = {
  id: '2zwQZ2hd93IvLb59t6pDl',
  slug: 'orchard',
  title: 'orchard',
  repoUrlNorm: 'github.com/example/orchard',
  rootCommitSha: null,
  settings: { push: true, autoAcceptReinforce: true },
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  pendingOps: 3,
  planWaiting: 0,
  workspaceIds: [],
  docs: null,
};

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: (path: string) => (path === '/wiki/spaces' ? Promise.resolve([SPACE]) : new Promise(() => undefined)),
}));

const open = (path: string, account: Account, accounts: Account[]) =>
  drawIn(account, accounts, (
    <Routes location={path}>
      <Route path="/wiki" element={<WikiPage route="home" />} />
      <Route path="/wiki/:space" element={<WikiPage route="home" />} />
      <Route path="/wiki/:space/review" element={<WikiPage route="review" />} />
    </Routes>
  ));
const chips = (within = '.wk-page') => [...document.querySelectorAll(`${within} .account-chip .account-chip-name`)].map((chip) => chip.textContent);

beforeEach(() => vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }));
afterEach(clear);

describe('the Wiki’s account chip', () => {
  it('stands beside the front page’s title in a team', async () => {
    await open('/wiki', acme(), [OWN, acme()]);
    expect(document.querySelector('.wk-index-head > .page-title')?.textContent).toBe('Wiki');
    expect(document.querySelector('.wk-index-head > .page-title + .account-chip')?.textContent).toContain('Acme');
    expect(chips()).toEqual(['Acme']);
  });

  it('stands by a wiki’s name in a team, in the side column and in the head a phone draws', async () => {
    await open('/wiki/orchard', acme(), [OWN, acme()]);
    for (const head of ['.wk-dir-col .wk-rail-head', '.wk-title-row .wk-name-title']) {
      expect(document.querySelector(`${head} .wk-select`)?.textContent, head).toBe('orchard');
      expect(chips(head), head).toEqual(['Acme']);
    }
    expect(chips()).toHaveLength(2);
  });

  it('stands by the wiki’s name on Review, which has no side column', async () => {
    await open('/wiki/orchard/review', acme(), [OWN, acme()]);
    expect(document.querySelector('.wk-dir-col')).toBeNull();
    expect(chips('.wk-title-row .wk-name-title')).toEqual(['Acme']);
    expect(chips()).toHaveLength(1);
  });

  it.each(['/wiki', '/wiki/orchard', '/wiki/orchard/review'])('is not drawn for a person with a personal account alone: %s', async (path) => {
    await open(path, OWN, [OWN]);
    expect(document.querySelector('.wk-page .page-title')).not.toBeNull();
    expect(document.querySelector('.account-chip')).toBeNull();
  });
});
