import { describe, expect, it } from 'vitest';
import { workspaceCreateBody, type PickedFolder } from './machineSetup';

describe('workspace creation payloads', () => {
  const folder: PickedFolder = {
    kind: 'github', repoId: 11, repository: 'example/docs', private: true,
    defaultBranch: 'main', ref: 'release', name: 'docs', path: '/repos/docs',
  };

  it('uses the single runner request for the only machine', () => {
    expect(workspaceCreateBody(folder, 'Docs', ['cloud'])).toEqual({
      name: 'Docs', runnerId: 'cloud', github: { repoId: 11, folder: 'docs', ref: 'release' },
    });
  });

  it('sends an ordered list for multiple GitHub attachments', () => {
    expect(workspaceCreateBody(folder, 'Docs', ['lab', 'cloud'])).toEqual({
      name: 'Docs', runnerIds: ['lab', 'cloud'], github: { repoId: 11, folder: 'docs', ref: 'release' },
    });
  });
});
