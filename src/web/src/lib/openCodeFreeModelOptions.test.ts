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

  it('offers every listed free model with its data policy in words', () => {
    expect(OPENCODE_FREE_MODELS.map(({ id }) => [id, option(id)?.freePolicy])).toEqual([
      ['opencode/deepseek-v4.1-flash-free', 'Keeps nothing'],
      ['opencode/hy4-flash-free', 'Keeps nothing'],
      ['opencode/mimo-v2.6-flash-free', 'Policy not stated'],
      ['opencode/big-pickle', 'May train on your code'],
      ['opencode/iceman-free', 'Kept and used for training'],
      ['opencode/flint-40b-free', 'May train on your code'],
      ['opencode/nemotron-3.5-lightning-free', 'Trial terms, logged'],
      ['opencode/nemotron-3.5-super-vl-free', 'Trial terms, logged'],
    ]);
  });

  it('leaves every other model as it was, in the catalogue\'s order, after OpenCode\'s own choice', () => {
    expect(options[0].value).toBe('');
    for (const other of OTHERS) expect(option(other)).toStrictEqual(row(other));
    expect(options.slice(1).map((o) => o.value)).toEqual([...FREE.filter((id) => !DEAD.includes(id)), ...OTHERS]);
  });

  it('shows a listed free model with the Free tag beside its policy, and any other by its name alone', () => {
    const html = (value: string) => renderToStaticMarkup(createElement(ModelOptionName, { option: option(value)! }));
    expect(html('opencode/iceman-free')).toContain('<span class="model-free-tag">Free</span>');
    expect(html('opencode/iceman-free')).toContain('Kept and used for training');
    expect(html('opencode/claude-sonnet-5')).toBe('opencode · claude-sonnet-5');
  });

  it('names the model "Managed by OpenCode" runs: one the owner\'s config brings, else the free default with its tag', () => {
    const managed = (ids: string[]) => modelOptionsFor(AgentProvider.OPENCODE, AgentProvider.OPENCODE, { opencode: ids.map(row) })[0];
    // Orbit Cloud's keyless catalogue, beam-free first: the default, which keeps nothing, never the first row.
    expect(managed(FREE)).toEqual({
      value: '',
      label: 'Managed by OpenCode · DeepSeek V4.1 Flash',
      freePolicy: 'Keeps nothing',
    });
    const html = renderToStaticMarkup(createElement(ModelOptionName, { option: managed(FREE) }));
    expect(html).toContain('Managed by OpenCode · DeepSeek V4.1 Flash<span class="model-free-tag">Free</span>');
    expect(html).toContain('Keeps nothing');
    // The next one that keeps nothing without it; none of those, OpenCode's own pick, unnamed.
    expect(managed(FREE.filter((id) => !id.includes('deepseek'))).label).toBe('Managed by OpenCode · Hy4 Flash');
    expect(managed(['opencode/beam-free', 'opencode/big-pickle', 'opencode/iceman-free'])).toEqual({ value: '', label: 'Managed by OpenCode' });
    // A model the owner's OpenCode config brings wins, named as the catalogue names it, with no Free tag.
    expect(managed([...FREE, 'anthropic/claude-sonnet-5'])).toEqual({ value: '', label: 'Managed by OpenCode · anthropic · claude-sonnet-5' });
    expect(options[0]).toEqual({ value: '', label: 'Managed by OpenCode · opencode · claude-sonnet-5' });
    // No catalogue yet: nothing to name.
    expect(modelOptionsFor(AgentProvider.OPENCODE, AgentProvider.OPENCODE)[0]).toEqual({ value: '', label: 'Managed by OpenCode' });
  });

  it('does not start a new session on a free model that is no longer offered', () => {
    const started = (model: string) =>
      newSessionModelFor(
        AgentProvider.OPENCODE,
        AgentProvider.OPENCODE,
        { engine: AgentProvider.OPENCODE, provider: AgentProvider.OPENCODE, model },
        catalog,
      );
    expect(started('opencode/beam-free')).toBe('');
    expect(started('opencode/iceman-free')).toBe('opencode/iceman-free');
    expect(started('openrouter/some-model-free')).toBe('openrouter/some-model-free');
  });
});
