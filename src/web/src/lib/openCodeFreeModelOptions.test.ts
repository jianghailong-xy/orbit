import { AgentProvider, OPENCODE_FREE_MODELS } from '@orbit/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { ModelOptionName } from '../components/ModelOptionName';
import { modelOptionsFor, newSessionModelFor } from './workspaceDefaults';

const row = (value: string) => ({ value, label: value.replace('/', ' · ') });

/** Every free model OpenCode 1.19.6 listed keyless, dead ones included, as the runner reports them. */
const FREE = [
  'beam-free',
  'big-pickle',
  'deepseek-v4.1-flash-free',
  'flint-40b-free',
  'glm-5.3-flash-free',
  'hy4-flash-free',
  'iceman-free',
  'inkling-2-small-free',
  'longcat-2.5-free',
  'mimo-v2.6-flash-free',
  'nemotron-3.5-lightning-free',
  'nemotron-3.5-super-vl-free',
].map((model) => `opencode/${model}`);
const DEAD = ['beam-free', 'inkling-2-small-free', 'glm-5.3-flash-free', 'longcat-2.5-free'].map((model) => `opencode/${model}`);
/** Not OpenCode's own free models: a paid one of its own, and other providers', whatever their ids end in. */
const OTHERS = ['opencode/claude-sonnet-5', 'anthropic/claude-sonnet-5', 'openrouter/some-model-free', 'local/big-pickle'];
const catalog = { opencode: [...FREE, ...OTHERS].map(row) };

const options = modelOptionsFor(AgentProvider.OPENCODE, AgentProvider.OPENCODE, catalog);
const option = (value: string) => options.find((o) => o.value === value);

describe("the OpenCode picker's options", () => {
  it('leaves out every free model the probe found dead', () => {
    for (const dead of DEAD) expect(option(dead)).toBeUndefined();
  });

  it('offers every listed free model by its own label, with its data policy in words', () => {
    expect(OPENCODE_FREE_MODELS.map(({ id }) => [id, option(id)?.label, option(id)?.freePolicy])).toEqual([
      ['opencode/deepseek-v4.1-flash-free', 'DeepSeek V4.1 Flash', "Doesn't keep or train on your code"],
      ['opencode/hy4-flash-free', 'Hy4 Flash', "Doesn't keep or train on your code"],
      ['opencode/mimo-v2.6-flash-free', 'MiMo V2.6 Flash', 'Policy not stated'],
      ['opencode/big-pickle', 'Big Pickle', 'May train on your code'],
      ['opencode/iceman-free', 'Iceman', 'Kept and used for training'],
      ['opencode/flint-40b-free', 'Flint 40B', 'May train on your code'],
      ['opencode/nemotron-3.5-lightning-free', 'Nemotron 3.5 Lightning', 'Trial terms, logged'],
      ['opencode/nemotron-3.5-super-vl-free', 'Nemotron 3.5 Super VL', 'Trial terms, logged'],
    ]);
  });

  it('names every model: the ones OpenCode\'s config brings first, then the free ones that keep nothing, then the rest', () => {
    // No "OpenCode picks" row (board docs/mocks/free-model-trial/03-opencode-picker.png).
    expect(options.some((o) => o.value === '')).toBe(false);
    for (const other of OTHERS) expect(option(other)).toStrictEqual({ ...row(other), group: 'own' });
    expect(options.map((o) => [o.value, o.group])).toEqual([
      ...OTHERS.map((id) => [id, 'own']),
      ['opencode/deepseek-v4.1-flash-free', 'safe'],
      ['opencode/hy4-flash-free', 'safe'],
      ['opencode/mimo-v2.6-flash-free', 'unsafe'],
      ['opencode/big-pickle', 'unsafe'],
      ['opencode/iceman-free', 'unsafe'],
      ['opencode/flint-40b-free', 'unsafe'],
      ['opencode/nemotron-3.5-lightning-free', 'unsafe'],
      ['opencode/nemotron-3.5-super-vl-free', 'unsafe'],
    ]);
    expect(options.filter((o) => o.recommended).map((o) => o.value)).toEqual(['opencode/deepseek-v4.1-flash-free']);
  });

  it('tags the recommended model, puts an unsafe policy in amber, and shows any other model by its name alone', () => {
    const html = (value: string) => renderToStaticMarkup(createElement(ModelOptionName, { option: option(value)! }));
    expect(html('opencode/deepseek-v4.1-flash-free')).toContain('DeepSeek V4.1 Flash<span class="model-recommended-tag">Recommended</span>');
    expect(html('opencode/deepseek-v4.1-flash-free')).toContain('<span class="model-free-policy">Doesn&#x27;t keep or train on your code</span>');
    expect(html('opencode/iceman-free')).toContain('<span class="model-free-policy is-unsafe">Kept and used for training</span>');
    expect(html('opencode/iceman-free')).not.toContain('Free<');
    expect(html('opencode/claude-sonnet-5')).toBe('opencode · claude-sonnet-5');
  });

  it('defaults a session that names no model to the one dispatch runs: the config\'s own, else a free one that keeps nothing', () => {
    const fallback = (ids: string[] | null) =>
      newSessionModelFor(AgentProvider.OPENCODE, AgentProvider.OPENCODE, null, ids ? { opencode: ids.map(row) } : null);
    // Orbit Cloud's keyless catalogue, beam-free first: the default, which keeps nothing, never the first row.
    expect(fallback(FREE)).toBe('opencode/deepseek-v4.1-flash-free');
    expect(fallback(FREE.filter((id) => !id.includes('deepseek')))).toBe('opencode/hy4-flash-free');
    // A model the owner's OpenCode config brings wins.
    expect(fallback([...FREE, 'anthropic/claude-sonnet-5'])).toBe('anthropic/claude-sonnet-5');
    // No catalogue yet, or none that keeps nothing: the trial's default, pinned, never OpenCode's own keyless pick.
    expect(fallback(null)).toBe('opencode/deepseek-v4.1-flash-free');
    expect(fallback(['opencode/beam-free', 'opencode/big-pickle'])).toBe('opencode/deepseek-v4.1-flash-free');
    expect(modelOptionsFor(AgentProvider.OPENCODE, AgentProvider.OPENCODE).map((o) => o.value)).toEqual(['opencode/deepseek-v4.1-flash-free']);
  });

  it('does not start a new session on a free model that is no longer offered', () => {
    const started = (model: string) =>
      newSessionModelFor(
        AgentProvider.OPENCODE,
        AgentProvider.OPENCODE,
        { engine: AgentProvider.OPENCODE, provider: AgentProvider.OPENCODE, model },
        catalog,
      );
    expect(started('opencode/beam-free')).toBe('opencode/claude-sonnet-5');
    expect(started('opencode/iceman-free')).toBe('opencode/iceman-free');
    expect(started('openrouter/some-model-free')).toBe('openrouter/some-model-free');
  });
});
