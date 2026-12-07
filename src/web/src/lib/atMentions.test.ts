import { describe, expect, it } from 'vitest';
import { infraMentions, MENTION_INFRA_MAX, runnerTitle } from './atMentions';

const ws = (name: string, runnerId = 'hpc') => ({ id: name, name, runnerId });
const workspaces = [ws('orbit-ws04'), ws('orbit-ws01'), ws('orbit-data'), ws('my-orbit'), ws('orbit-macos', 'mac')];
const runners = [
  { id: 'hpc', name: 'hpc', hostname: 'hpc-01', online: true },
  { id: 'mac', name: 'runner-7', displayName: 'mac-mini', online: false },
];

describe('infraMentions', () => {
  it('finds nothing for a blank @: that stays recent sessions', () => {
    expect(infraMentions('  ', workspaces, runners)).toEqual({ workspaces: [], machines: [] });
  });

  it('matches names case-insensitively, prefix matches first, a few at most', () => {
    const out = infraMentions('ORBIT', workspaces, runners);
    expect(out.workspaces.map((w) => w.name)).toEqual(['orbit-data', 'orbit-macos', 'orbit-ws01']);
    expect(out.workspaces).toHaveLength(MENTION_INFRA_MAX);
    expect(infraMentions('orbit-ws01', workspaces, runners).workspaces.map((w) => w.name)).toEqual(['orbit-ws01']);
    // A contained match still counts, after the prefix ones.
    expect(infraMentions('rbit-w', workspaces, runners).workspaces.map((w) => w.name)).toEqual(['orbit-ws01', 'orbit-ws04']);
  });

  it('finds a machine by the name it is shown as, its runner name or its hostname, online or not', () => {
    expect(infraMentions('mac', workspaces, runners).machines.map(runnerTitle)).toEqual(['mac-mini']);
    expect(infraMentions('runner-7', workspaces, runners).machines.map(runnerTitle)).toEqual(['mac-mini']);
    expect(infraMentions('hpc-0', workspaces, runners).machines.map(runnerTitle)).toEqual(['hpc']);
  });
});
