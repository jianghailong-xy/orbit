// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApprovalInfo } from '../api';
import { ApprovalPanel, rememberRulesFor } from './ApprovalPanel';

let root: Root;
const onDecide = vi.fn();

/** As `serviceCardInput` writes it (src/apiserver/src/managed-runners/service-approval.ts). */
const CREATE = {
  action: 'create', name: 'wikids', purpose: 'Runs Wikids as a permanent public site with its own database.',
  components: [
    {
      name: 'web', source: 'a copy of sandbox 0196e000', command: 'npm start', port: 3000, reachableFrom: 'the app’s URL, and the other components',
      startsAfter: ['db'], environment: { LOG_LEVEL: 'info', GREETING: 'hello world' }, setByOrbit: ['DATABASE_URL'], secretsItNeeds: ['AUTH_SECRET'],
      keptFolders: ['uploads (/data)'], notKept: ['/run/x is declared by the image and not kept: Orbit provides that folder itself.'],
    },
    { name: 'db', source: 'Postgres, set up by Orbit (postgres:17.12-bookworm)', port: 5432, reachableFrom: 'the other components only', environment: {}, secretsItNeeds: [], keptFolders: ['db-data (/var/lib/postgresql/data)'] },
  ],
  cpu: 0.5, memoryMiB: 2048, diskGiB: 8, monthlyCoreHours: 365, visibility: 'public', publicMinutes: null, backups: true,
  publicAccess: 'Asked for. It opens once you confirm a second card.', afterDeploy: 'Kept after a deploy: uploads (/data).', notice: 'Metered in core-hours.',
  writeSalt: 'salt-value', writeDigest: 'digest-value',
};

function show(toolName: string, input: unknown): HTMLElement {
  const approval = { id: 'a1', toolName, input, status: 'PENDING' } as unknown as ApprovalInfo;
  act(() => root.render(<MemoryRouter><ApprovalPanel approval={approval} onDecide={onDecide} /></MemoryRouter>));
  return document.body;
}
const buttons = () => [...document.body.querySelectorAll('button')].map((b) => b.textContent);

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  onDecide.mockReset();
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ''; });

describe('the approval card of a hosted app', () => {
  it('shows the whole app: variables with their values, secrets by name, the disk and its folders', () => {
    const el = show('orbit_service_create', CREATE);
    expect(el.querySelector('.approval-head')?.textContent).toBe('Create the app “wikids”?');
    expect(el.querySelector('[data-component="web"] [data-group="environment"]')?.textContent).toBe('Environment variables:LOG_LEVEL=infoGREETING=hello world');
    expect(el.querySelector('[data-component="web"] [data-group="secrets"]')?.textContent).toBe('Secrets, by name only: AUTH_SECRET, DATABASE_URL (set by Orbit)');
    for (const part of [
      'npm start', 'on port 3000', 'Starts after: db', 'uploads (/data)', '/run/x is declared by the image and not kept', 'db-data (/var/lib/postgresql/data)',
    ]) expect(el.textContent).toContain(part);
    expect([...el.querySelectorAll('.approval-meta span')].map((s) => s.textContent)).toEqual([
      '0.5 core · 2 GiB memory', '8 GiB disk', 'About 365 core-hours a month', 'Backups on', 'Public',
    ]);
    expect(el.textContent).toContain('It opens once you confirm a second card.');
    expect(el.textContent).toContain('You will be asked for AUTH_SECRET next.');
    expect(el.textContent).not.toMatch(/salt-value|digest-value|orbit_service_create/);
    expect(buttons()).toEqual(['Create app', 'Decline']);
  });

  it('answers with one press each way', () => {
    show('orbit_service_create', CREATE);
    act(() => { document.body.querySelectorAll('button')[0].click(); });
    expect(onDecide).toHaveBeenLastCalledWith('a1', 'allow');
    act(() => { document.body.querySelectorAll('button')[1].click(); });
    expect(onDecide).toHaveBeenLastCalledWith('a1', 'deny');
  });

  it('says what a deploy changes and what is no longer mounted', () => {
    const el = show('orbit_service_deploy', {
      ...CREATE, action: 'deploy', changes: ['web gets other values for LOG_LEVEL.', 'worker is removed.'], noLongerMounted: 'The app no longer sees cache. The data stays on its disk.',
    });
    expect(el.textContent).toContain('Deploy a new version of “wikids”?');
    expect([...el.querySelectorAll('.app-approval-list li')].map((li) => li.textContent)).toEqual(['web gets other values for LOG_LEVEL.', 'worker is removed.']);
    expect(el.textContent).toContain('The app no longer sees cache.');
    expect(el.textContent).not.toContain('You will be asked for');
  });

  it('shows both sizes when a disk grows, and what a delete takes', () => {
    show('orbit_service_grow_disk', { action: 'grow disk', name: 'wikids', url: 'https://wikids.orbitd.app', diskGiB: 16, diskGiBNow: 8, usedNow: '91%', notice: 'A disk can never shrink again.' });
    expect(document.body.textContent).toContain('Grow the disk of “wikids” to 16 GiB?');
    expect([...document.body.querySelectorAll('.approval-meta span')].map((s) => s.textContent)).toEqual(['Disk from 8 GiB to 16 GiB', '91% used now']);
    expect(document.body.textContent).toContain('A disk can never shrink again.');
    show('orbit_service_delete', { action: 'delete', name: 'wikids', url: null, notice: 'Permanently deletes the hosted service.' });
    expect(document.body.textContent).toContain('Delete the app “wikids”?');
    expect(document.body.textContent).toContain('Permanently deletes the hosted service.');
  });

  it('offers no “always allow”, which the server would not honour, and draws an undescribed ask as a plain call', () => {
    expect(rememberRulesFor({ toolName: 'orbit_service_deploy', input: CREATE } as unknown as ApprovalInfo)).toEqual([]);
    expect(show('orbit_service_create', { anything: 1 }).querySelector('.approval-tool-chip')?.textContent).toBe('orbit_service_create');
  });
});
