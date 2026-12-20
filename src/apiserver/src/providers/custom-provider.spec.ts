import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { encryptSecret } from './provider-crypto';
import { AgentProvider, providerPreset } from '@orbit/shared';
import { isBuiltinProvider, resolveProviderExec } from './custom-provider';
import { setModelCatalog } from './model-catalog';

const row = (over: Partial<Parameters<typeof resolveProviderExec>[0]['customRow'] & object> = {}) => ({
  runtime: 'claude',
  baseUrl: 'https://api.deepseek.com/anthropic',
  apiKeyEnc: encryptSecret('sk-ds'),
  defaultModel: 'deepseek-chat',
  enabled: true,
  ...over,
});

test('custom-provider', async (t) => {
  process.env.PROVIDER_SECRET_KEY = 'test-master-key';

  await t.test('isBuiltinProvider: built-ins and unset are built-in; a slug is not', () => {
    assert.equal(isBuiltinProvider('claude'), true);
    assert.equal(isBuiltinProvider('codex'), true);
    assert.equal(isBuiltinProvider('kimi'), true);
    assert.equal(isBuiltinProvider('kimi', false), false);
    assert.equal(isBuiltinProvider('opencode'), true);
    // Like opencode, and unlike kimi, the discriminator is not consulted: migration 0367 moved any
    // configured provider or pool that held the slug aside before it became a runtime keyword.
    assert.equal(isBuiltinProvider('antigravity'), true);
    assert.equal(isBuiltinProvider('antigravity', false), true);
    assert.equal(isBuiltinProvider(null), true);
    assert.equal(isBuiltinProvider(undefined), true);
    assert.equal(isBuiltinProvider('deepseek'), false);
  });

  await t.test('a stale old-replica kimi identity cannot dispatch on the runner Claude login', () => {
    assert.throws(() => resolveProviderExec({
      declaredProvider: AgentProvider.KIMI,
      declaredProviderBuiltin: false,
      customRow: null,
      sessionModel: 'kimi-k2.7-code',
    }), /provider not available/);
  });

  await t.test('built-in claude: model kept, workspace env passed through, no injection', () => {
    const exec = resolveProviderExec({
      declaredProvider: 'claude',
      customRow: null,
      sessionModel: 'claude-opus-4-8',
      workspaceModel: null,
      workspaceEnv: { FOO: 'bar' },
    });
    assert.equal(exec.provider, 'claude');
    assert.equal(exec.model, 'claude-opus-4-8');
    assert.deepEqual(exec.env, { FOO: 'bar' });
  });

  await t.test('built-in resolution follows session > legacy bridge > runtime > catalog > static', () => {
    const base = {
      declaredProvider: AgentProvider.CODEX,
      customRow: null,
      runtimeDefaultModels: { codex: 'gpt-runtime' },
      workspaceModel: null,
      modelCatalog: { codex: [{ value: 'gpt-catalog', label: 'Catalog' }] },
    };
    assert.equal(resolveProviderExec({ ...base, sessionModel: 'gpt-catalog' }).model, 'gpt-catalog');
    assert.equal(resolveProviderExec({ ...base, sessionModel: null }).model, 'gpt-runtime');
    assert.equal(
      resolveProviderExec({
        ...base,
        sessionModel: null,
        workspaceModel: 'gpt-legacy-workspace',
        usesRuntimeDefaultModel: false,
      }).model,
      'gpt-legacy-workspace',
    );
    assert.equal(
      resolveProviderExec({ ...base, sessionModel: null, runtimeDefaultModels: {} }).model,
      'gpt-catalog',
    );
    assert.equal(
      resolveProviderExec({
        ...base,
        sessionModel: null,
        runtimeDefaultModels: {},
        workspaceModel: 'gpt-legacy-workspace',
        usesRuntimeDefaultModel: false,
      }).model,
      'gpt-legacy-workspace',
    );
    assert.equal(
      resolveProviderExec({
        ...base,
        sessionModel: null,
        runtimeDefaultModels: {},
        workspaceModel: null,
        modelCatalog: {},
      }).model,
      'gpt-5.6-sol',
    );
  });

  await t.test('cross-runtime defaults are skipped and a legacy pin keeps old safety coercion', () => {
    const exec = resolveProviderExec({
      declaredProvider: AgentProvider.CODEX,
      customRow: null,
      sessionModel: null,
      runtimeDefaultModels: { codex: 'claude-opus-5' },
      workspaceModel: null,
      modelCatalog: { codex: [{ value: 'gpt-catalog', label: 'Catalog' }] },
    });
    assert.equal(exec.model, 'gpt-catalog');

    const legacy = resolveProviderExec({
      declaredProvider: AgentProvider.CODEX,
      customRow: null,
      sessionModel: null,
      runtimeDefaultModels: { codex: 'gpt-runtime' },
      workspaceModel: 'claude-opus-5',
      usesRuntimeDefaultModel: false,
    });
    assert.equal(legacy.model, 'gpt-5.6-sol');

    // A cross-runtime session value is not a model this runtime ever offered, so it retires like
    // any other absent id and lands on the catalog the runner actually reports.
    const explicit = resolveProviderExec({
      declaredProvider: AgentProvider.CODEX,
      customRow: null,
      sessionModel: 'claude-opus-5',
      modelCatalog: { codex: [{ value: 'gpt-catalog', label: 'Catalog' }] },
    });
    assert.equal(explicit.model, 'gpt-catalog');
    // With no catalog to judge against, the old static coercion still stands.
    assert.equal(
      resolveProviderExec({
        declaredProvider: AgentProvider.CODEX,
        customRow: null,
        sessionModel: 'claude-opus-5',
      }).model,
      'gpt-5.6-sol',
    );
  });

  await t.test('a session model the runtime no longer offers yields to its current default', () => {
    const base = {
      declaredProvider: AgentProvider.CLAUDE,
      customRow: null,
      modelCatalog: { claude: [{ value: 'claude-opus-6', label: 'Opus 6' }] },
    };
    // The reported symptom: a session pinned to last generation's Opus keeps running it forever.
    const retired = resolveProviderExec({ ...base, sessionModel: 'claude-opus-5' });
    assert.equal(retired.model, 'claude-opus-6');
    // Flagged so claim rewrites the row — otherwise the pickers keep showing a model nothing runs.
    assert.equal(retired.retiredPin, true);

    // A model the catalog still lists is untouched, and says so.
    const live = resolveProviderExec({ ...base, sessionModel: 'claude-opus-6' });
    assert.equal(live.model, 'claude-opus-6');
    assert.equal(live.retiredPin, undefined);

    // An alias/gateway id the Runtime itself reports is current by definition, catalog or not —
    // this is `claude`'s settings.json naming `opus`, `opusplan` or `best`.
    assert.equal(
      resolveProviderExec({ ...base, sessionModel: 'opus', runtimeDefaultModels: { claude: 'opus' } })
        .model,
      'opus',
    );
    // A runner that has reported no catalog can retire nothing.
    assert.equal(
      resolveProviderExec({ ...base, modelCatalog: {}, sessionModel: 'claude-opus-5' }).model,
      'claude-opus-5',
    );
    // OpenCode owns model selection and reports a slice of a multi-provider space, so its pins
    // are never judged against that list.
    assert.equal(
      resolveProviderExec({
        declaredProvider: AgentProvider.OPENCODE,
        customRow: null,
        sessionModel: 'anthropic/claude-sonnet-4-5',
        modelCatalog: { opencode: [{ value: 'openai/gpt-5', label: 'GPT-5' }] },
      }).model,
      'anthropic/claude-sonnet-4-5',
    );
  });

  await t.test('configured providers ignore runner runtime/catalog defaults', () => {
    const exec = resolveProviderExec({
      declaredProvider: 'deepseek',
      customRow: row(),
      sessionModel: null,
      runtimeDefaultModels: { claude: 'claude-opus-5' },
      workspaceModel: null,
      modelCatalog: { claude: [{ value: 'claude-sonnet-5', label: 'Sonnet' }] },
    });
    assert.equal(exec.model, 'deepseek-chat');
  });

  await t.test('built-in codex: a stale claude-* model is coerced to the codex default', () => {
    const exec = resolveProviderExec({
      declaredProvider: 'codex',
      customRow: null,
      sessionModel: 'claude-opus-4-8',
      workspaceModel: null,
      workspaceEnv: null,
    });
    assert.equal(exec.provider, 'codex');
    assert.equal(exec.model, 'gpt-5.6-sol');
  });

  await t.test('built-in kimi: dispatches directly with its own default', () => {
    const exec = resolveProviderExec({
      declaredProvider: 'kimi',
      customRow: null,
      sessionModel: null,
      workspaceModel: null,
      workspaceEnv: null,
    });
    assert.equal(exec.provider, 'kimi');
    assert.equal(exec.model, 'kimi-code/kimi-for-coding');
  });

  const kimiRow = (over: Record<string, unknown> = {}) =>
    row({
      runtime: 'kimi',
      baseUrl: 'https://api.moonshot.ai/v1',
      apiKeyEnc: encryptSecret('sk-moon'),
      defaultModel: 'kimi-k2.7-code',
      ...over,
    });

  await t.test('configured kimi provider: the Kimi CLI runs on this row, not the runner sign-in', () => {
    const exec = resolveProviderExec({
      declaredProvider: 'moonshot',
      customRow: kimiRow(),
      sessionModel: null,
      workspaceModel: null,
      workspaceEnv: { KEEP: '1' },
    });
    assert.equal(exec.provider, 'kimi');
    assert.equal(exec.model, 'kimi-k2.7-code');
    // The CLI activates its injected provider only with the whole set present; a missing half
    // silently leaves the session on whatever account that machine is signed into.
    assert.equal(exec.env?.KIMI_MODEL_NAME, 'kimi-k2.7-code');
    assert.equal(exec.env?.KIMI_MODEL_API_KEY, 'sk-moon');
    assert.equal(exec.env?.KIMI_MODEL_BASE_URL, 'https://api.moonshot.ai/v1');
    assert.equal(exec.env?.KIMI_MODEL_PROVIDER_TYPE, 'kimi');
    assert.equal(exec.env?.KEEP, '1');
    // Nothing Anthropic-shaped rides along — that pair is what used to send this key to Claude.
    assert.equal(exec.env?.ANTHROPIC_BASE_URL, undefined);
    assert.equal(exec.env?.ANTHROPIC_AUTH_TOKEN, undefined);
  });

  await t.test('configured kimi provider: the chosen model travels in the environment', () => {
    const exec = resolveProviderExec({
      declaredProvider: 'moonshot',
      customRow: kimiRow(),
      sessionModel: 'kimi-k3',
      workspaceModel: null,
      workspaceEnv: null,
    });
    // Kimi's ACP `model` option would switch the session back to the runner's own sign-in, so
    // KIMI_MODEL_NAME is the only place the picked model can reach the CLI.
    assert.equal(exec.model, 'kimi-k3');
    assert.equal(exec.env?.KIMI_MODEL_NAME, 'kimi-k3');
  });

  await t.test('built-in opencode: model and workspace env pass through untouched', () => {
    const exec = resolveProviderExec({
      declaredProvider: 'opencode',
      customRow: null,
      sessionModel: 'anthropic/claude-sonnet-4-5',
      workspaceModel: null,
      workspaceEnv: { KEEP: '1' },
    });
    assert.equal(exec.provider, 'opencode');
    assert.equal(exec.model, 'anthropic/claude-sonnet-4-5');
    // Nothing is added alongside the workspace's own env — the control plane injects no credential.
    assert.deepEqual(exec.env, { KEEP: '1' });
  });

  await t.test('built-in opencode with no model: never a dead free model or one that trains, an owner-configured model still wins', () => {
    const keyless = ['beam-free', 'big-pickle', 'deepseek-v4.1-flash-free', 'glm-5.3-flash-free', 'hy4-flash-free', 'iceman-free']
      .map((model) => ({ value: `opencode/${model}`, label: model }));
    const managed = (opencode: Array<{ value: string; label: string }>, runtimeDefaultModels: Record<string, string> = {}) =>
      resolveProviderExec({
        declaredProvider: AgentProvider.OPENCODE,
        customRow: null,
        sessionModel: null,
        workspaceModel: null,
        runtimeDefaultModels,
        modelCatalog: { opencode },
      }).model;
    // Orbit Cloud's keyless catalogue, first row beam-free (2026-12-03): the shared default, not the first row.
    assert.equal(managed(keyless), 'opencode/deepseek-v4.1-flash-free');
    // Without the default: the next free model that keeps nothing; and with none of those, no model, so OpenCode
    // picks for itself, as a session with an empty catalogue always has.
    assert.equal(managed(keyless.filter((row) => !row.value.includes('deepseek'))), 'opencode/hy4-flash-free');
    assert.equal(managed(keyless.filter((row) => /beam|glm|big-pickle|iceman/.test(row.value))), '');
    assert.equal(managed([]), '');
    // A model the owner's OpenCode config brings a key for wins as before, even listed after the free ones.
    assert.equal(managed([{ value: 'anthropic/claude-sonnet-5-5', label: 'Sonnet' }, ...keyless]), 'anthropic/claude-sonnet-5-5');
    assert.equal(managed([...keyless, { value: 'deepseek/deepseek-chat', label: 'DeepSeek' }]), 'deepseek/deepseek-chat');
    // A runtime default wins when it is not a free model; a free one is left to the same rule.
    assert.equal(managed(keyless, { opencode: 'openai/gpt-5' }), 'openai/gpt-5');
    assert.equal(managed(keyless, { opencode: 'opencode/beam-free' }), 'opencode/deepseek-v4.1-flash-free');
    // An explicit pick is never second-guessed, dead or not.
    assert.equal(
      resolveProviderExec({
        declaredProvider: AgentProvider.OPENCODE,
        customRow: null,
        sessionModel: 'opencode/big-pickle',
        modelCatalog: { opencode: keyless },
      }).model,
      'opencode/big-pickle',
    );
    // Every other engine still takes the first catalogue row.
    assert.equal(
      resolveProviderExec({
        declaredProvider: AgentProvider.CODEX,
        customRow: null,
        sessionModel: null,
        workspaceModel: null,
        modelCatalog: { codex: [{ value: 'gpt-5.6-sol', label: 'GPT-5.6' }, { value: 'gpt-5.5', label: 'GPT-5.5' }] },
      }).model,
      'gpt-5.6-sol',
    );
  });

  await t.test('built-in antigravity: a gemini pin and the workspace env pass through untouched', () => {
    const exec = resolveProviderExec({
      declaredProvider: AgentProvider.ANTIGRAVITY,
      customRow: null,
      sessionModel: 'gemini-3.1-pro',
      workspaceModel: null,
      workspaceEnv: { GEMINI_API_KEY: 'from-the-workspace' },
    });
    assert.equal(exec.provider, AgentProvider.ANTIGRAVITY);
    assert.equal(exec.model, 'gemini-3.1-pro');
    // agy reads its Gemini key from its own environment; the control plane injects nothing.
    assert.deepEqual(exec.env, { GEMINI_API_KEY: 'from-the-workspace' });
  });

  await t.test('built-in antigravity: an unpinned session runs the runtime default, else agy\'s own', () => {
    const catalog = {
      antigravity: [
        { value: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', reasoningLevels: ['low', 'medium', 'high'] },
        { value: 'gemini-3.1-pro', label: 'Gemini 3.1 Pro', reasoningLevels: ['low', 'high'] },
      ],
    };
    const unpinned = { declaredProvider: AgentProvider.ANTIGRAVITY, customRow: null, sessionModel: null };
    // What the runner says agy defaults to wins over the catalogue's first row...
    assert.equal(
      resolveProviderExec({
        ...unpinned,
        runtimeDefaultModels: { antigravity: 'gemini-3.1-pro' },
        modelCatalog: catalog,
      }).model,
      'gemini-3.1-pro',
    );
    assert.equal(resolveProviderExec({ ...unpinned, modelCatalog: catalog }).model, 'gemini-3.8-flash');
    // ...and with neither, no `--model` at all: agy runs its own default.
    assert.equal(resolveProviderExec(unpinned).model, '');
    // Another runtime's model is not agy's, so it is dropped rather than handed to `--model`.
    assert.equal(
      resolveProviderExec({ ...unpinned, sessionModel: 'claude-opus-5' }).model,
      '',
    );
  });

  await t.test('built-in antigravity: a Google sign-in’s models survive dispatch', () => {
    // The account catalogue `agy models` reports after a Google sign-in (contract §16.7): the
    // Gemini rows plus Claude Opus/Sonnet 5.5 and GPT-OSS. Judging `gemini-…` alone dropped every
    // extra row, and the session silently ran agy's own Gemini default instead of the pick.
    const catalog = {
      antigravity: [
        { value: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', reasoningLevels: ['low', 'medium', 'high'] },
        { value: 'claude-opus-5-5', label: 'Claude Opus 5.5', reasoningLevels: ['low', 'medium', 'high'] },
        { value: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', reasoningLevels: ['low', 'medium', 'high'] },
        { value: 'gpt-oss-120b', label: 'GPT-OSS 120B', reasoningLevels: ['medium'] },
      ],
    };
    const base = { declaredProvider: AgentProvider.ANTIGRAVITY, customRow: null, modelCatalog: catalog };
    const opus = resolveProviderExec({ ...base, sessionModel: 'claude-opus-5-5' });
    assert.equal(opus.model, 'claude-opus-5-5');
    assert.equal(opus.retiredPin, undefined);
    assert.equal(
      resolveProviderExec({ ...base, sessionModel: 'gpt-oss-120b' }).model,
      'gpt-oss-120b',
    );
    // A level-suffixed slug the CLI also accepts names that same model: its base row vouches for
    // it, so it is neither rewritten nor dropped as retired.
    const slug = resolveProviderExec({ ...base, sessionModel: 'claude-sonnet-5-5-medium' });
    assert.equal(slug.model, 'claude-sonnet-5-5-medium');
    assert.equal(slug.retiredPin, undefined);
    // An id the catalogue does not carry is still retired — to what the runner runs, never to a
    // substitute model chosen for it.
    const stale = resolveProviderExec({ ...base, sessionModel: 'gemini-3.7-flash' });
    assert.equal(stale.model, 'gemini-3.8-flash');
    assert.equal(stale.retiredPin, true);
  });

  await t.test('built-in antigravity: a pin agy no longer lists yields to the current default', () => {
    const base = {
      declaredProvider: AgentProvider.ANTIGRAVITY,
      customRow: null,
      modelCatalog: { antigravity: [{ value: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash' }] },
    };
    // Judged against agy's own catalogue, as claude/codex/kimi pins are.
    const retired = resolveProviderExec({ ...base, sessionModel: 'gemini-3.6-flash' });
    assert.equal(retired.model, 'gemini-3.8-flash');
    assert.equal(retired.retiredPin, true);
    const live = resolveProviderExec({ ...base, sessionModel: 'gemini-3.8-flash' });
    assert.equal(live.model, 'gemini-3.8-flash');
    assert.equal(live.retiredPin, undefined);
  });

  // What the Gemini preset saves (migration 0372 moves the older rows onto the same shape).
  const geminiRow = (over: Record<string, unknown> = {}) =>
    row({
      runtime: AgentProvider.ANTIGRAVITY,
      baseUrl: 'https://generativelanguage.googleapis.com',
      apiKeyEnc: encryptSecret('AIza-gemini'),
      defaultModel: 'gemini-2.5-pro',
      presetSlug: 'gemini',
      followsPreset: true,
      ...over,
    });

  await t.test('configured Gemini provider: agy runs on this row, with its key and endpoint', () => {
    const exec = resolveProviderExec({
      declaredProvider: 'gemini',
      customRow: geminiRow(),
      sessionModel: 'gemini-3.1-pro',
      workspaceModel: null,
      workspaceEnv: { KEEP: '1', GEMINI_API_KEY: 'typed-into-the-workspace' },
    });
    assert.equal(exec.provider, AgentProvider.ANTIGRAVITY);
    assert.equal(exec.model, 'gemini-3.1-pro');
    // agy reads both from its environment and nothing else: the key is the whole sign-in, and the
    // base URL is the host it appends /v1beta/models/… to. The row's key beats one typed into the
    // workspace, as every provider's env does.
    assert.deepEqual(exec.env, {
      KEEP: '1',
      GEMINI_API_KEY: 'AIza-gemini',
      GOOGLE_GEMINI_BASE_URL: 'https://generativelanguage.googleapis.com',
    });
  });

  await t.test("configured Gemini provider: a model-less session runs agy's, and a Codex-era pin yields", () => {
    const catalog = {
      antigravity: [
        { value: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', reasoningLevels: ['low', 'medium', 'high'] },
        { value: 'gemini-3.1-pro', label: 'Gemini 3.1 Pro', reasoningLevels: ['low', 'high'] },
      ],
    };
    const base = { declaredProvider: 'gemini', customRow: geminiRow(), modelCatalog: catalog };
    // Gemini is agy's own endpoint, so the runner's report of `agy models` is the model space, as
    // Anthropic's is Claude's — not the gemini-2.5-pro this row stored when it ran on Codex.
    assert.equal(resolveProviderExec({ ...base, sessionModel: null }).model, 'gemini-3.8-flash');
    assert.equal(
      resolveProviderExec({ ...base, sessionModel: null, modelCatalog: undefined }).model,
      providerPreset('gemini')!.defaultModel,
    );
    // A session pinned while this ran on Codex names a model agy refuses to start on.
    const retired = resolveProviderExec({ ...base, sessionModel: 'gemini-2.5-pro' });
    assert.equal(retired.model, 'gemini-3.8-flash');
    assert.equal(retired.retiredPin, true);
    const live = resolveProviderExec({ ...base, sessionModel: 'gemini-3.1-pro' });
    assert.equal(live.model, 'gemini-3.1-pro');
    assert.equal(live.retiredPin, undefined);
  });

  await t.test('preset-backed provider: a retired stored default yields to the catalogue', () => {
    // The row was created when Anthropic's preset defaulted to a model we no longer list; nothing
    // has been saved since, so only the preset link can keep dispatch off a dead model id.
    const exec = resolveProviderExec({
      declaredProvider: 'anthropic',
      customRow: row({ presetSlug: 'anthropic', followsPreset: true, defaultModel: 'claude-opus-4-0' }),
      sessionModel: null,
      workspaceModel: null,
    });
    assert.equal(exec.model, providerPreset('anthropic')!.defaultModel);
    // An explicit pick still wins over both.
    const picked = resolveProviderExec({
      declaredProvider: 'anthropic',
      customRow: row({ presetSlug: 'anthropic', followsPreset: true, defaultModel: 'claude-opus-4-0' }),
      sessionModel: 'claude-haiku-4-5-20251001',
      workspaceModel: null,
    });
    assert.equal(picked.model, 'claude-haiku-4-5-20251001');
  });

  await t.test("a vendor on the runtime CLI's own endpoint follows the runner's live catalogue", () => {
    // The preset's list is a fallback for these rows, not a catalogue — so a model-less session
    // must dispatch (and materialize) the newest model the installed CLI reports, exactly as the
    // pickers already show it. Otherwise a BYOK Anthropic provider keeps starting on the shipped
    // fallback long after its successor landed.
    const anthropic = () =>
      row({ presetSlug: 'anthropic', followsPreset: true, defaultModel: 'claude-opus-4-8' });
    const catalogue = {
      claude: [
        { value: 'claude-opus-6', label: 'Opus 6' },
        { value: 'claude-haiku-4-5-20251001', label: 'Haiku 4.5' },
      ],
    };
    const fromCatalogue = resolveProviderExec({
      declaredProvider: 'anthropic',
      customRow: anthropic(),
      sessionModel: null,
      modelCatalog: catalogue,
    });
    assert.equal(fromCatalogue.model, 'claude-opus-6');
    // The runtime's own reported default outranks the catalogue, as in the pickers.
    const fromRuntime = resolveProviderExec({
      declaredProvider: 'anthropic',
      customRow: anthropic(),
      sessionModel: null,
      runtimeDefaultModels: { claude: 'claude-sonnet-5' },
      modelCatalog: catalogue,
    });
    assert.equal(fromRuntime.model, 'claude-sonnet-5');
    // An explicit session pick still wins over both.
    const picked = resolveProviderExec({
      declaredProvider: 'anthropic',
      customRow: anthropic(),
      sessionModel: 'claude-haiku-4-5-20251001',
      runtimeDefaultModels: { claude: 'claude-sonnet-5' },
      modelCatalog: catalogue,
    });
    assert.equal(picked.model, 'claude-haiku-4-5-20251001');
  });

  await t.test('a third-party vendor keeps its own default despite the runner catalogue', () => {
    // The runner probes its own Claude CLI, which says nothing about what DeepSeek serves: reading
    // that catalogue here would dispatch a claude model id at an endpoint that has never heard of
    // it. Only the vendors whose endpoint IS that CLI's follow it.
    const exec = resolveProviderExec({
      declaredProvider: 'deepseek',
      customRow: row({ presetSlug: 'deepseek', followsPreset: true, defaultModel: null }),
      sessionModel: null,
      runtimeDefaultModels: { claude: 'claude-opus-6' },
      modelCatalog: { claude: [{ value: 'claude-opus-6', label: 'Opus 6' }] },
    });
    assert.equal(exec.model, providerPreset('deepseek')!.defaultModel);
  });

  await t.test('custom provider preserves a legacy Workspace pin until claim materializes it', () => {
    const exec = resolveProviderExec({
      declaredProvider: 'deepseek',
      customRow: row(),
      sessionModel: '  \t ',
      workspaceModel: 'hidden-legacy-workspace-model',
      usesRuntimeDefaultModel: false,
      workspaceEnv: { KEEP: '1' },
    });
    assert.equal(exec.provider, 'claude'); // runner-facing runtime
    assert.equal(exec.model, 'hidden-legacy-workspace-model');
    assert.equal(exec.env?.ANTHROPIC_BASE_URL, 'https://api.deepseek.com/anthropic');
    assert.equal(exec.env?.ANTHROPIC_AUTH_TOKEN, 'sk-ds');
    assert.equal(exec.env?.KEEP, '1'); // workspace env preserved
  });

  await t.test('custom provider: an explicit session model wins over the provider default', () => {
    const exec = resolveProviderExec({
      declaredProvider: 'deepseek',
      customRow: row(),
      sessionModel: 'deepseek-reasoner',
      workspaceModel: null,
      workspaceEnv: null,
    });
    assert.equal(exec.model, 'deepseek-reasoner');
  });

  await t.test('provider env overrides a user-typed workspace env of the same name', () => {
    const exec = resolveProviderExec({
      declaredProvider: 'deepseek',
      customRow: row({ baseUrl: 'https://real', apiKeyEnc: encryptSecret('realkey') }),
      sessionModel: null,
      workspaceModel: null,
      workspaceEnv: { ANTHROPIC_BASE_URL: 'https://user-typed' },
    });
    assert.equal(exec.env?.ANTHROPIC_BASE_URL, 'https://real');
    assert.equal(exec.env?.ANTHROPIC_AUTH_TOKEN, 'realkey');
  });

  // Otherwise Claude Code opens every turn by warning that unsetting the key would restore
  // claude.ai connectors — advice that would break the provider it was injected for.
  await t.test('custom provider turns claude.ai connectors off instead of being warned about them', () => {
    const exec = resolveProviderExec({
      declaredProvider: 'deepseek',
      customRow: row(),
      sessionModel: null,
      workspaceModel: null,
      workspaceEnv: null,
    });
    assert.equal(exec.env?.ENABLE_CLAUDEAI_MCP_SERVERS, '0');
  });

  // Explore is declared `inherit` but capped at the opus tier, and the cap fires whenever the
  // session's model isn't a Claude family id — on this endpoint every research subagent would run
  // the vendor's top model instead of the one the session is on. The CLI consults neither the
  // session model nor CLAUDE_CODE_SUBAGENT_MODEL on that path (measured on 2.1.278), so this
  // switch is the one that makes Explore inherit.
  await t.test('custom provider keeps Explore subagents on the session model', () => {
    const exec = resolveProviderExec({
      declaredProvider: 'deepseek',
      customRow: row(),
      sessionModel: null,
      workspaceModel: null,
      workspaceEnv: null,
    });
    assert.equal(exec.env?.CLAUDE_CODE_DISABLE_EXPLORE_INHERIT_CAP, '1');
  });

  // A conversation that has run on Anthropic's own endpoint carries its late tool discoveries
  // inline (`tool_definition`); replayed to a vendor shim that speaks only the by-name form, every
  // turn answers 422 — and the CLI's own fallback never fires because the vendor's wording is not
  // the one its rejection classifier knows. Off by env, the engine re-declares those tools in
  // `tools[]` instead, which is the shape such a shim accepts.
  await t.test('a vendor endpoint is told not to inline late tool definitions', () => {
    const exec = resolveProviderExec({
      declaredProvider: 'deepseek',
      customRow: row(),
      sessionModel: null,
      workspaceModel: null,
      workspaceEnv: null,
    });
    assert.equal(exec.env?.CLAUDE_CODE_INLINE_TOOLS, 'false');
  });

  // Anthropic's own API serves the inline form, so a BYOK row pointed at it keeps the shape — the
  // env that turns it off is for the hosts that do not.
  await t.test('a row pointed at Anthropic keeps inline tool definitions', () => {
    const exec = resolveProviderExec({
      declaredProvider: 'anthropic',
      customRow: row({ baseUrl: 'https://api.anthropic.com' }),
      sessionModel: null,
      workspaceModel: null,
      workspaceEnv: null,
    });
    assert.equal(exec.env?.CLAUDE_CODE_INLINE_TOOLS, undefined);
    assert.equal(exec.env?.ANTHROPIC_BASE_URL, 'https://api.anthropic.com');
  });

  // The CLI assumes 200k for a model id its own catalog doesn't describe and auto-compacts the
  // session inside that; DeepSeek's shim serves no /v1/models for it to learn the real window from.
  // The preset's declared window is the one authoritative number, so it rides in the env the CLI
  // reads for exactly this purpose — less the compaction reserve (custom-provider.ts explains it).
  await t.test('a preset-declared window reaches the CLI as CLAUDE_CODE_MAX_CONTEXT_TOKENS', () => {
    const exec = resolveProviderExec({
      declaredProvider: 'deepseek',
      customRow: row({ presetSlug: 'deepseek', followsPreset: true }),
      sessionModel: 'deepseek-v4-pro',
      workspaceModel: null,
      workspaceEnv: null,
    });
    assert.equal(exec.env?.CLAUDE_CODE_MAX_CONTEXT_TOKENS, '875000');
  });

  // A models.dev refresh merges newer models into the offered list; those carry their own windows,
  // and a session pinned to one must get the same injection the shipped floor gets.
  await t.test('a catalog-merged model window also reaches the CLI', () => {
    setModelCatalog(
      new Map([
        ['deepseek', [{ value: 'deepseek-v5-pro', label: 'DeepSeek V5 Pro', contextWindow: 1_000_000 }]],
      ]),
    );
    try {
      const exec = resolveProviderExec({
        declaredProvider: 'deepseek',
        customRow: row({ presetSlug: 'deepseek', followsPreset: true }),
        sessionModel: 'deepseek-v5-pro',
        workspaceModel: null,
        workspaceEnv: null,
      });
      assert.equal(exec.env?.CLAUDE_CODE_MAX_CONTEXT_TOKENS, '875000');
    } finally {
      setModelCatalog(new Map());
    }
  });

  // -------------------------------------------------------------------------------------------
  // The compaction dead-end, with the production numbers (session 01a005f5, 2026-11-04, run_event
  // seqs 3424057-3424075).
  //
  // Claude Code's auto-compact line is `declaredWindow - maxOutputTokens`, and 32,000 is the
  // completion budget on every request it sent (Claude Code 2.1.318, measured: a conversation
  // reporting 968,000 tokens with a 1,000,000-token window compacts; one reporting 960,000 does
  // not). The compaction request then re-sends the conversation WITH that 32,000, so at the
  // trigger line it exactly fills the declared window. Any excess the compaction request carries
  // over the last ordinary request takes it past the endpoint's hard cap, whose 400 is
  // deliberately non-retryable (shared/src/events.ts). A failed compaction leaves the transcript
  // as large as it was, so every following turn compacts and 400s again: the session is wedged.
  // -------------------------------------------------------------------------------------------
  const ENDPOINT_CAP = 1_048_576; // deepseek-flash's hard limit, as the endpoint's 400 states it
  const CLI_OUTPUT_BUDGET = 32_000; // max_tokens on every request those sessions sent
  // The last ordinary request measured 1,015,430 tokens; the compaction request that followed
  // carried 1,081,492 in the messages — the part of the transcript an ordinary request does not
  // carry (that session had compacted 15 times before it).
  const TRANSCRIPT_EXCESS = 1_081_492 - 1_015_430;
  const POST_COMPACTION_TOKENS = 12_016; // the 2026-10-22 compaction in that session: post_tokens

  /** One session's request loop against the endpoint, for a session that has compacted before.
   *  `active` is what the CLI's trigger measures — the conversation its last ordinary request
   *  carried — and it grows every turn. Returns every request sent, how many the endpoint refused,
   *  and how many compactions ran.
   *
   *  A refused request is not retried differently: the transcript never shrank, so the next turn
   *  measures the same thing and sends the same request again. That repetition is the dead-end. */
  function runSession(
    window: number,
    turns: number,
    startTokens = 900_000, // the session creeping up on the line at ~2,800 tokens a turn
  ): { sent: number[]; refused: number; compactions: number } {
    let active = startTokens;
    const sent: number[] = [];
    let refused = 0;
    let compactions = 0;
    for (let i = 0; i < turns; i += 1) {
      const compacting = active >= window - CLI_OUTPUT_BUDGET;
      // A compaction request carries the transcript, which is TRANSCRIPT_EXCESS larger than the
      // active conversation an ordinary request carries; both add the CLI's completion budget.
      const tokens = compacting
        ? active + TRANSCRIPT_EXCESS + CLI_OUTPUT_BUDGET
        : active + CLI_OUTPUT_BUDGET;
      sent.push(tokens);
      if (tokens > ENDPOINT_CAP) {
        refused += 1;
        continue;
      }
      if (compacting) {
        compactions += 1;
        active = POST_COMPACTION_TOKENS;
      } else {
        active += 2_800;
      }
    }
    return { sent, refused, compactions };
  }

  await t.test('a custom window leaves the CLI room to compact under the endpoint cap', () => {
    setModelCatalog(
      new Map([
        ['deepseek', [{ value: 'deepseek-flash', label: 'DeepSeek V4.1 Flash', contextWindow: ENDPOINT_CAP }]],
      ]),
    );
    try {
      const exec = resolveProviderExec({
        declaredProvider: 'deepseek',
        customRow: row({ presetSlug: 'deepseek', followsPreset: true }),
        sessionModel: 'deepseek-flash',
        workspaceModel: null,
        workspaceEnv: null,
      });
      const declared = Number(exec.env?.CLAUDE_CODE_MAX_CONTEXT_TOKENS);
      assert.ok(declared > 0, 'the endpoint window must still be declared to the CLI');

      // The invariant: the line the CLI compacts at, plus the whole compaction request, fits.
      assert.ok(
        declared + TRANSCRIPT_EXCESS <= ENDPOINT_CAP,
        `a compaction request from the trigger line (${declared} + ${TRANSCRIPT_EXCESS}) ` +
          `must fit the endpoint's ${ENDPOINT_CAP}-token cap`,
      );

      // And the same session, run turn by turn, compacts and never sees a 400.
      const run = runSession(declared, 400);
      assert.equal(run.refused, 0, `no request was refused: ${run.sent.filter((n) => n > ENDPOINT_CAP)}`);
      assert.ok(run.compactions > 1, 'the run really did hit the compaction path, more than once');

      // On the number main declared — the endpoint's own maximum — the same session tries to
      // compact, the endpoint refuses it, and every following turn repeats that same request.
      const unfixed = runSession(ENDPOINT_CAP, 400);
      const refused = unfixed.sent.filter((n) => n > ENDPOINT_CAP);
      assert.ok(refused.length > 1, 'the unreserved window reproduces the dead-end it was fixed for');
      assert.equal(new Set(refused).size, 1, 'every following turn re-sends the same refused request');
      assert.equal(unfixed.compactions, 0, 'no compaction ever succeeded');

      // A session nowhere near the limit is untouched: it sends exactly what it sent before,
      // because the reserve only moves where compaction starts.
      const quiet = runSession(declared, 20, 100_000);
      assert.deepEqual(quiet.sent, runSession(ENDPOINT_CAP, 20, 100_000).sent);
      assert.equal(quiet.compactions, 0);
    } finally {
      setModelCatalog(new Map());
    }
  });

  await t.test('no window is invented for a model the preset does not describe', () => {
    const exec = resolveProviderExec({
      declaredProvider: 'deepseek',
      customRow: row({ presetSlug: 'deepseek', followsPreset: true }),
      sessionModel: 'deepseek-chat',
      workspaceModel: null,
      workspaceEnv: null,
    });
    assert.equal(exec.env?.CLAUDE_CODE_MAX_CONTEXT_TOKENS, undefined);
  });

  // A self-hosted endpoint (vLLM serving the Anthropic Messages API) has no preset and no catalogue:
  // the row is the only description of its model there is, and the server refuses every request
  // past the window it was started with.
  const selfHosted = (reasoningLevels?: string[]) =>
    row({
      baseUrl: 'http://127.0.0.1:8000',
      apiKeyEnc: encryptSecret('EMPTY'),
      defaultModel: 'qwen3.8-27b-fp8',
      models: [
        {
          value: 'qwen3.8-27b-fp8',
          label: 'Qwen3.8 27B FP8',
          contextWindow: 131072,
          ...(reasoningLevels ? { reasoningLevels } : {}),
        },
      ],
    });

  await t.test("a self-hosted model's own declared window reaches the CLI", () => {
    const exec = resolveProviderExec({
      declaredProvider: 'local-vllm',
      customRow: selfHosted(),
      sessionModel: null,
      workspaceModel: null,
      workspaceEnv: null,
    });
    assert.equal(exec.provider, AgentProvider.CLAUDE);
    assert.equal(exec.model, 'qwen3.8-27b-fp8');
    assert.equal(exec.env?.ANTHROPIC_BASE_URL, 'http://127.0.0.1:8000');
    assert.equal(exec.env?.ANTHROPIC_AUTH_TOKEN, 'EMPTY');
    assert.equal(exec.env?.CLAUDE_CODE_MAX_CONTEXT_TOKENS, '114688');
    // No declaration: effort is left exactly as it always was.
    assert.equal(exec.reasoningLevels, undefined);
    assert.equal(exec.env?.CLAUDE_CODE_EFFORT_LEVEL, undefined);
  });

  // `orbit wiki verify` calls the session's own model through a clean Claude Code of its own, and
  // reads which model that is from the environment the provider injected (wiki contract
  // `agentSurface.verify.model`): the model resolved for the session, beside its endpoint.
  await t.test('a self-hosted provider names the session model beside the endpoint that serves it', () => {
    const exec = resolveProviderExec({
      declaredProvider: 'local-vllm',
      customRow: selfHosted(),
      sessionModel: 'qwen3.8-27b-fp8',
      workspaceModel: null,
      workspaceEnv: null,
    });
    assert.equal(exec.model, 'qwen3.8-27b-fp8');
    assert.equal(exec.env?.ANTHROPIC_MODEL, exec.model);
    assert.equal(exec.env?.ANTHROPIC_BASE_URL, 'http://127.0.0.1:8000');
  });

  await t.test('the levels a model declares travel with the exec for dispatch to map onto', () => {
    const exec = resolveProviderExec({
      declaredProvider: 'local-vllm',
      customRow: selfHosted(['low', 'medium', 'xhigh']),
      sessionModel: 'qwen3.8-27b-fp8',
      workspaceModel: null,
      workspaceEnv: null,
    });
    assert.deepEqual(exec.reasoningLevels, ['low', 'medium', 'xhigh']);
    // Mapped per request by the claim, not pinned for the process: an effort frame still moves it.
    assert.equal(exec.env?.CLAUDE_CODE_EFFORT_LEVEL, undefined);
  });

  // The CLI sends an effort for every model it does not recognise; `unset` is its own word for
  // "send no effort parameter", and nothing else stops it.
  await t.test('a model declared to take no effort tells the CLI to send none', () => {
    const exec = resolveProviderExec({
      declaredProvider: 'local-vllm',
      customRow: selfHosted([]),
      sessionModel: 'qwen3.8-27b-fp8',
      workspaceModel: null,
      workspaceEnv: null,
    });
    assert.deepEqual(exec.reasoningLevels, []);
    assert.equal(exec.env?.CLAUDE_CODE_EFFORT_LEVEL, 'unset');
  });

  await t.test('a declaration is read for the Claude runtime only', () => {
    const exec = resolveProviderExec({
      declaredProvider: 'local-vllm',
      customRow: { ...selfHosted(['low']), runtime: 'codex' },
      sessionModel: 'qwen3.8-27b-fp8',
      workspaceModel: null,
      workspaceEnv: null,
    });
    assert.equal(exec.reasoningLevels, undefined);
  });

  // A codex-runtime provider never launches the claude CLI, so the flag has nothing to say there.
  await t.test('codex-runtime provider gets only the OpenAI-compatible vars', () => {
    const exec = resolveProviderExec({
      declaredProvider: 'deepseek',
      customRow: row({ runtime: 'codex' }),
      sessionModel: null,
      workspaceModel: null,
      workspaceEnv: null,
    });
    assert.deepEqual(Object.keys(exec.env ?? {}).sort(), ['OPENAI_API_KEY', 'OPENAI_BASE_URL']);
  });

  await t.test('a disabled custom row cannot dispatch on the runner Claude login during rolling deploy', () => {
    assert.throws(() => resolveProviderExec({
      declaredProvider: 'deepseek',
      customRow: row({ enabled: false }),
      sessionModel: null,
      workspaceModel: 'claude-opus-4-8',
      usesRuntimeDefaultModel: false,
      runtimeDefaultModels: { claude: 'claude-sonnet-5' },
      workspaceEnv: { A: '1' },
    }), /provider is disabled/);
  });

  await t.test('new model-less sessions ignore legacy Workspace pins and use Runtime defaults', () => {
    const exec = resolveProviderExec({
      declaredProvider: AgentProvider.CODEX,
      customRow: null,
      sessionModel: null,
      usesRuntimeDefaultModel: true,
      workspaceModel: 'gpt-legacy-workspace',
      runtimeDefaultModels: { codex: 'gpt-runtime' },
    });
    assert.equal(exec.model, 'gpt-runtime');
  });

  await t.test('old-replica model-less sessions retain the old static fallback without an Workspace', () => {
    const exec = resolveProviderExec({
      declaredProvider: AgentProvider.CODEX,
      customRow: null,
      sessionModel: null,
      usesRuntimeDefaultModel: false,
      workspaceModel: null,
      runtimeDefaultModels: { codex: 'gpt-runtime' },
    });
    assert.equal(exec.model, 'gpt-5.6-sol');
  });

  await t.test('a Codex pool narrows a model-less session default to the models its accounts offer', () => {
    const freePool = row({
      runtime: AgentProvider.CODEX,
      presetSlug: 'openai',
      followsPreset: true,
      defaultModel: null,
      sessionToken: 'orbit-gwl-test',
      offeredModels: ['gpt-reserve', 'gpt-6-luna', 'gpt-5.6-luna'],
    });
    // Runner default is a paid-plan model (gpt-6.3-astra): pick the first offered model from the runner catalog.
    assert.equal(
      resolveProviderExec({
        engine: AgentProvider.CODEX,
        declaredProvider: 'codex-pool',
        declaredProviderBuiltin: false,
        customRow: freePool,
        sessionModel: null,
        runtimeDefaultModels: { codex: 'gpt-6.3-astra' },
        modelCatalog: {
          codex: [
            { value: 'gpt-6.3-astra', label: 'GPT-6.3 Astra' },
            { value: 'gpt-5.6-luna', label: 'GPT-5.6 Luna' },
          ],
        },
      }).model,
      'gpt-5.6-luna',
    );
    // With no catalog overlap, fall back to the first offered model rather than a paid-plan default.
    assert.equal(
      resolveProviderExec({
        engine: AgentProvider.CODEX,
        declaredProvider: 'codex-pool',
        declaredProviderBuiltin: false,
        customRow: freePool,
        sessionModel: null,
        runtimeDefaultModels: { codex: 'gpt-6.3-astra' },
        modelCatalog: { codex: [{ value: 'gpt-6.3-astra', label: 'GPT-6.3 Astra' }] },
      }).model,
      'gpt-reserve',
    );
    // When the runner default IS offered, keep it.
    assert.equal(
      resolveProviderExec({
        engine: AgentProvider.CODEX,
        declaredProvider: 'codex-pool',
        declaredProviderBuiltin: false,
        customRow: { ...freePool, offeredModels: ['gpt-6.3-astra', 'gpt-5.6-luna'] },
        sessionModel: null,
        runtimeDefaultModels: { codex: 'gpt-6.3-astra' },
        modelCatalog: { codex: [{ value: 'gpt-5.6-luna', label: 'GPT-5.6 Luna' }] },
      }).model,
      'gpt-6.3-astra',
    );
  });
});
