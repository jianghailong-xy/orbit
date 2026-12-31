import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ProjectOpenItemsView } from '@orbit/shared';
import { ProjectDoneDeclineRow } from './ProjectDoneDeclineRow';
import { formatDoneDateTime } from '../lib/projectDone';

/** The sentences as they read in English, spelled out so that a reworded catalog fails here. */
const DONE_DECLINE_HEADING = 'You said not yet';
const DONE_DECLINE_HINT = 'The card comes back after the coordinator changes something.';

const items: ProjectOpenItemsView = {
  needsYou: [], withCoordinator: [],
  latestDoneRequestDecline: { note: 'Android build still fails on the release key.', declinedAt: '2026-11-10T10:12:00Z' },
};
describe('the owner’s Not yet row', () => {
  it('renders the server’s note and timestamp in the grey info row', () => {
    const html = renderToStaticMarkup(<ProjectDoneDeclineRow items={items} />);
    expect(html).toContain('project-done-decline-row');
    expect(html).toContain(`<strong>${DONE_DECLINE_HEADING} · ${formatDoneDateTime(items.latestDoneRequestDecline!.declinedAt)}</strong>`);
    expect(html).toContain('“Android build still fails on the release key.”');
    expect(html).toContain(DONE_DECLINE_HINT);
  });
  it('hides when a newer request is open even if a cached decline is present', () => {
    const newer = { ...items, doneRequest: { itemId: 'new-request' } } as ProjectOpenItemsView;
    expect(renderToStaticMarkup(<ProjectDoneDeclineRow items={newer} />)).toBe('');
  });
  it.each([undefined, { needsYou: [], withCoordinator: [] }, { ...items, latestDoneRequestDecline: null }])('hides without a decline', (view) => {
    expect(renderToStaticMarkup(<ProjectDoneDeclineRow items={view} />)).toBe('');
  });
});

it('keeps the decline sentences on the same catalog keys across web, iOS and Android', () => {
  const swift = readFileSync(new URL('../../../macos/OrbitKit/Sources/OrbitKit/App/ProjectDone.swift', import.meta.url), 'utf8');
  const kotlin = readFileSync(new URL('../../../android/app/src/main/kotlin/io/orbitd/android/projects/ProjectDone.kt', import.meta.url), 'utf8');
  const catalog = JSON.parse(readFileSync(new URL('../../../shared/locales/en/projects.json', import.meta.url), 'utf8')) as Record<string, string>;
  for (const [name, key, value] of [['declineHeading', 'doneDeclineHeading', DONE_DECLINE_HEADING], ['declineHint', 'doneDeclineHint', DONE_DECLINE_HINT]]) {
    expect(catalog[key]).toBe(value);
    expect(kotlin).toContain(`val ${name} get() = t(Projects.${key})`);
  }
  // The heading also names the member who answered, so Swift asks for both keys at once.
  expect(swift).toContain('l10n.decided(OrbitL10n.Projects.doneDeclineHeading, OrbitL10n.Projects.doneDeclineHeadingByMember, by: name)');
  expect(swift).toContain('public var declineHint: String { t(OrbitL10n.Projects.doneDeclineHint) }');
});
