import { describe, expect, it } from 'vitest';
import { type ProjectStartSettings, differingStartSettings } from './project-start';

const ASKED: ProjectStartSettings = {
  line: 'PROJECT_BRANCH',
  automatic: true,
  maxConcurrentTasks: 3,
  mergeCheckCommand: 'npm test',
};

describe('differingStartSettings', () => {
  it('names nothing when the settings are what was asked for', () => {
    expect(differingStartSettings(ASKED, {
      ...ASKED,
      projectBranchName: 'refs/heads/project/abc',
    })).toEqual([]);
  });

  it('names every setting that differs, in card order', () => {
    expect(differingStartSettings(ASKED, {
      line: 'MAIN',
      automatic: false,
      maxConcurrentTasks: 1,
      mergeCheckCommand: null,
    })).toEqual(['line', 'maxConcurrentTasks', 'mergeCheckCommand']);
  });

  it('never names Automatic: every project is, whatever a request stored before that said', () => {
    expect(differingStartSettings({ ...ASKED, automatic: false }, ASKED)).toEqual([]);
    const { automatic: _retired, ...withoutIt } = ASKED;
    expect(differingStartSettings(withoutIt, ASKED)).toEqual([]);
    expect(differingStartSettings(ASKED, withoutIt)).toEqual([]);
  });

  it('counts a branch it named and did not get, and not one it left to the project', () => {
    const named = { ...ASKED, projectBranchName: 'refs/heads/project/next' };
    expect(differingStartSettings(named, { ...named, projectBranchName: 'refs/heads/project/other' }))
      .toEqual(['line']);
    expect(differingStartSettings(named, named)).toEqual([]);
  });

  it('counts a main branch it named and did not get as the line, and not one it left to the project', () => {
    const named = { ...ASKED, upstreamRef: 'refs/heads/master' };
    expect(differingStartSettings(named, { ...named, upstreamRef: 'refs/heads/main' })).toEqual(['line']);
    expect(differingStartSettings(named, named)).toEqual([]);
    expect(differingStartSettings(ASKED, { ...ASKED, upstreamRef: 'refs/heads/develop' })).toEqual([]);
  });

  it('compares a merge check as it is stored: trimmed, and blank is none', () => {
    expect(differingStartSettings({ ...ASKED, mergeCheckCommand: '  npm test ' }, ASKED)).toEqual([]);
    expect(differingStartSettings({ ...ASKED, mergeCheckCommand: '   ' }, { ...ASKED, mergeCheckCommand: null }))
      .toEqual([]);
  });
});
