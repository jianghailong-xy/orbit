import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { WikiSpaceHealth } from '@orbit/shared';
import {
  WIKI_CHANGE_WORKSPACE,
  WIKI_CHECK_AND_RUN,
  WIKI_DAILY_LIMIT_HIT,
  WIKI_PROBE_CHECKING,
  WIKI_PROBE_FAILED,
  WIKI_RUN_NOW,
  WIKI_RUN_REFUSED,
  WIKI_RUN_STARTED,
  WIKI_RUN_UNDER_WAY,
  WIKI_USE_FOLDER,
  WIKI_USE_FOLDER_NOTE,
  WIKI_USE_FOLDER_TITLE,
  wikiPageRunNow,
  wikiRepoCard,
  wikiRunNow,
  type WikiRepoCard,
} from './wikiRepoCard';

/**
 * The Settings maintenance card's repository part, proved against `src/shared/src/wiki-repo-card.fixture.json` — the file
 * OrbitKit's WikiRepoCardParityTests and Android's WikiRepoCardTest read too, so the three clients say the same words.
 */
interface Fixture {
  now: string;
  copy: Record<string, string>;
  cases: Array<{ name: string; health: WikiSpaceHealth; card: WikiRepoCard | null; runNow: Pick<WikiRepoCard, 'canRun' | 'blocked'> | null }>;
}

function fixture(): Fixture {
  const path = [
    resolve(process.cwd(), '../shared/src/wiki-repo-card.fixture.json'),
    resolve(process.cwd(), 'src/shared/src/wiki-repo-card.fixture.json'),
  ].find((candidate) => existsSync(candidate));
  if (!path) throw new Error(`wiki-repo-card.fixture.json not found from ${process.cwd()}`);
  return JSON.parse(readFileSync(path, 'utf8')) as Fixture;
}

const shared = fixture();

describe('the maintenance card says the fixture’s words for every case', () => {
  it.each(shared.cases.map((one) => [one.name, one] as const))('%s', (_name, one) => {
    expect(wikiRepoCard(one.health, Date.parse(shared.now))).toEqual(one.card);
    expect(wikiRunNow(one.health, Date.parse(shared.now))).toEqual(one.runNow);
  });

  it('offers Run now on the Wiki page whenever maintenance is on, off with the card’s reason', () => {
    for (const one of shared.cases) {
      const page = wikiPageRunNow(one.health);
      if (!one.health.maintenance.enabled) expect(page, one.name).toBeNull();
      else {
        const blocked = one.health.maintenance.running ? WIKI_RUN_UNDER_WAY : one.health.maintenance.dailyLimitReached ? WIKI_DAILY_LIMIT_HIT : null;
        expect(page, one.name).toEqual({ canRun: blocked === null, blocked });
      }
    }
  });

  it('offers no Run now on the Wiki page for a health that says nothing of maintenance', () => {
    expect(wikiPageRunNow({ maintenance: null } as unknown as Pick<WikiSpaceHealth, 'maintenance'>)).toBeNull();
    expect(wikiRepoCard({ maintenance: null, repo: null } as unknown as WikiSpaceHealth, Date.now())).toBeNull();
  });

  it('names its buttons and its confirmation in the fixture’s words', () => {
    expect({
      checkAndRun: WIKI_CHECK_AND_RUN,
      runNow: WIKI_RUN_NOW,
      changeWorkspace: WIKI_CHANGE_WORKSPACE,
      useFolder: WIKI_USE_FOLDER,
      useFolderTitle: WIKI_USE_FOLDER_TITLE,
      useFolderNote: WIKI_USE_FOLDER_NOTE,
      dailyLimit: WIKI_DAILY_LIMIT_HIT,
      runUnderWay: WIKI_RUN_UNDER_WAY,
      runStarted: WIKI_RUN_STARTED,
      runRefused: WIKI_RUN_REFUSED,
      probeChecking: WIKI_PROBE_CHECKING,
      probeFailed: WIKI_PROBE_FAILED,
    }).toEqual(shared.copy);
  });
});
