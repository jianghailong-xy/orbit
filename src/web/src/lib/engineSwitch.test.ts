import { AgentProvider, type RunnerEngineHealth } from '@orbit/shared';
import { describe, expect, it } from 'vitest';
import { engineSwitchTargets } from './engineSwitch';
import { engineChoices } from './sessionProviderChoices';

const later = new Date(Date.now() + 3_600_000).toISOString();
const engines = (auth: 'yes' | 'no' = 'yes'): RunnerEngineHealth[] => [
  { engine: 'claude', installed: true, auth: 'yes' },
  { engine: 'codex', installed: true, auth },
  { engine: 'kimi', installed: false },
] as RunnerEngineHealth[];

const targets = (planUsage: unknown, health = engines(), configured: unknown[] = []) => {
  const sources = { configured: configured as never, engineHealth: health, planUsage: planUsage as never };
  return engineSwitchTargets(engineChoices(sources), AgentProvider.CLAUDE, { ...sources, automaticOn: () => false });
};
const codexUsage = (used: number) => ({ codex: { provider: 'codex', primary: { utilization: used, resetsAt: later, windowDurationMins: 300 } } });

describe('the engines a stopped session can continue on', () => {
  it('lists another signed-in engine with what is left, and never the session’s own or one not installed', () => {
    const listed = targets(codexUsage(29));
    expect(listed.map((t) => t.engine)).toEqual([AgentProvider.CODEX]);
    expect(listed[0]).toMatchObject({ provider: 'codex', vendor: 'OpenAI', percentLeft: 71 });
    expect(listed[0].spent).toBeUndefined();
  });

  it('keeps a spent sign-in on the list with its reset', () => {
    expect(targets(codexUsage(100))[0]).toMatchObject({ provider: 'codex', spent: { resetsAt: later } });
  });

  it('leaves out an engine that is signed out', () => {
    expect(targets(null, engines('no'))).toEqual([]);
  });

  it('moves to a key of the same engine when the sign-in is spent', () => {
    const key = {
      slug: 'work-openai', label: 'Work OpenAI', runtime: 'codex', engines: ['codex'],
      models: [{ value: 'gpt-x', label: 'GPT X' }], defaultModel: 'gpt-x',
    };
    const [codex] = targets(codexUsage(100), engines(), [key]);
    expect(codex).toMatchObject({ provider: 'work-openai', vendor: 'Work OpenAI' });
    expect(codex.spent).toBeUndefined();
  });

  it('never moves to Orbit’s own models, even where the workspace last ran on them', () => {
    const orbit = {
      slug: 'orbit-models', label: 'Orbit', runtime: 'opencode', engines: ['opencode'],
      models: [{ value: 'deepseek-flash', label: 'DeepSeek V4.1 Flash' }], defaultModel: 'deepseek-flash',
    };
    const health = [...engines('no'), { engine: 'opencode', installed: true, auth: 'unknown' }] as RunnerEngineHealth[];
    const sources = { configured: [orbit] as never, engineHealth: health, planUsage: null };
    const choices = engineChoices(sources, [{ engine: AgentProvider.OPENCODE, provider: 'orbit-models' }]);
    expect(choices.find((engine) => engine.slug === AgentProvider.OPENCODE)?.provider?.slug).toBe('orbit-models');
    const listed = engineSwitchTargets(choices, AgentProvider.CLAUDE, { ...sources, automaticOn: () => false });
    expect(listed.map((t) => t.provider)).toEqual(['opencode']);
  });
});
