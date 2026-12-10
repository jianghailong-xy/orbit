import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { encodeId } from './idCodec';
import type { ManagedRunner } from './managedRunner';
import {
  NEW_WORKSPACE,
  NEW_WORKSPACE_ON,
  machineNewWorkspacePath,
  newWorkspaceMachineDetail,
  newWorkspaceMachines,
} from './newWorkspace';

const CLOUD = '0196a000-0000-7000-8000-000000000001';
const MAC = '0196a000-0000-7000-8000-000000000002';
const BUILD = '0196a000-0000-7000-8000-000000000003';

describe('newWorkspace copy and helpers', () => {
  it('matches macOS NewWorkspaceCopy strings and workspace count details', () => {
    expect(NEW_WORKSPACE).toBe('New workspace');
    expect(NEW_WORKSPACE_ON).toBe('New workspace on');
    expect(newWorkspaceMachineDetail(0, true)).toBe('No workspaces yet');
    expect(newWorkspaceMachineDetail(1, true)).toBe('1 workspace');
    expect(newWorkspaceMachineDetail(4, true)).toBe('4 workspaces');
    expect(newWorkspaceMachineDetail(0, false)).toBe('Offline · No workspaces yet');
    expect(newWorkspaceMachineDetail(2, false)).toBe('Offline · 2 workspaces');
    expect(newWorkspaceMachineDetail(3, false, 'Asleep')).toBe('Asleep · 3 workspaces');
  });

  it('orders Orbit Cloud first, counts workspaces per runner, and carries Cloud state', () => {
    const runners = [
      { id: MAC, name: 'mac-mini', online: true },
      { id: CLOUD, name: 'managed-runner', online: false, managed: true },
      { id: BUILD, name: 'build-box', online: false },
    ];
    const workspaces = [
      { id: 'w1', name: 'api', createdAt: '2026-01-01T00:00:00Z', runnerId: MAC },
      { id: 'w2', name: 'web', createdAt: '2026-01-02T00:00:00Z', runnerId: MAC },
      { id: 'w3', name: 'cloud-app', createdAt: '2026-01-03T00:00:00Z', runnerId: CLOUD },
    ];
    const fixture = JSON.parse(readFileSync('../shared/src/managed-runner-states.fixture.json', 'utf8'));
    const sleepingStatus = {
      ...fixture.states.find((sample: { name: string }) => sample.name === 'sleeping').status,
      runnerId: CLOUD,
    };
    const managed = {
      status: sleepingStatus,
      display: { kind: 'sleeping', ensure: false, title: 'Asleep' },
    } as unknown as ManagedRunner;

    expect(newWorkspaceMachines(runners, workspaces, managed, CLOUD)).toEqual([
      { id: CLOUD, name: 'Orbit Cloud', online: false, cloud: true, workspaces: 1, detail: 'Asleep · 1 workspace' },
      { id: MAC, name: 'mac-mini', online: true, cloud: false, workspaces: 2, detail: '2 workspaces' },
      { id: BUILD, name: 'build-box', online: false, cloud: false, workspaces: 0, detail: 'Offline · No workspaces yet' },
    ]);
  });

  it('appends ?add=1 only when the machine already holds a workspace', () => {
    expect(machineNewWorkspacePath(MAC, false)).toBe(`/runners/${encodeId(MAC)}/new`);
    expect(machineNewWorkspacePath(MAC, true)).toBe(`/runners/${encodeId(MAC)}/new?add=1`);
  });
});
