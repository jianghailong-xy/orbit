import { describe, expect, it } from 'vitest';
import { AgentProvider, PI_PERMISSION_MODES, PermissionMode } from './enums';
import { DEFAULT_MODEL_BY_PROVIDER, fastModeAvailable, modelForProvider } from './models';
import { autoAvailable, derivePermissionSemantics, runtimeApprovalSupport } from './permissionSemantics';
import {
  PI_DIALECT_API,
  piBaseUrl,
  piDialect,
  piKeyModel,
  piKeyOf,
  piKeyProvider,
} from './piKeys';
import {
  ALL_ENGINES,
  ENGINE_CLI_NAMES,
  credentialEngines,
  defaultEngineOf,
  isEngine,
  isEngineCompatible,
  type EngineCredential,
} from './providerEngines';
import {
  PROVIDER_TRANSPORTS,
  SESSION_CURRENT_WORK_ROUTING_V1,
  SESSION_PI_STEER_V1,
  runtimeTakesMidTurnSteer,
  supportsMidTurnSteer,
  supportsSteerWithdraw,
  supportsTargetBoundCurrentWorkSteer,
} from './providerTransport';

const key = (
  runtime: string | null,
  presetSlug: string | null,
  baseUrl: string,
  subscriptionToken = false,
): EngineCredential => ({ kind: 'key', runtime, presetSlug, baseUrl, subscriptionToken });

describe('P1 PI engine in @orbit/shared', () => {
  it('registers PI as the ninth engine with display name Pi and multi-vendor model passthrough', () => {
    expect(AgentProvider.PI).toBe('pi');
    expect(ALL_ENGINES[ALL_ENGINES.length - 1]).toBe(AgentProvider.PI);
    expect(ALL_ENGINES).toHaveLength(9);
    expect(ENGINE_CLI_NAMES[AgentProvider.PI]).toBe('Pi');
    expect(isEngine('pi')).toBe(true);
    for (const bad of ['PI', 'Pi', 'pi-cli', 'pi-coding-agent', ' pi']) expect(isEngine(bad)).toBe(false);
    expect(DEFAULT_MODEL_BY_PROVIDER[AgentProvider.PI]).toBe('');
    expect(modelForProvider(AgentProvider.PI)).toBe('');
    for (const model of [
      'anthropic/claude-opus-5',
      'claude-opus-5-5',
      'gpt-5.6-sol',
      'kimi-k2.7-code',
      'gemini-3.8-flash',
      'custom-local/my-model',
    ]) {
      expect(modelForProvider(AgentProvider.PI, model)).toBe(model);
    }
    expect(fastModeAvailable(AgentProvider.PI, 'claude-opus-5')).toBe(false);
  });

  it('supports runner-local ~/.pi/agent config and all 4 model-API BYOK dialects while excluding cursor and sk-ant-oat', () => {
    const own: EngineCredential = { kind: 'pi' };
    expect(credentialEngines(own)).toEqual([AgentProvider.PI]);
    expect(defaultEngineOf(own)).toBe(AgentProvider.PI);
    expect(isEngineCompatible(AgentProvider.PI, own)).toBe(true);
    expect(isEngineCompatible(AgentProvider.OPENCODE, own)).toBe(false);

    // All 4 model-API dialects accept PI while keeping their native engine first.
    const compatibleKeys: Array<[EngineCredential, AgentProvider]> = [
      [key('claude', 'anthropic', 'https://api.anthropic.com'), AgentProvider.CLAUDE],
      [key('claude', 'deepseek', 'https://api.deepseek.com/anthropic'), AgentProvider.CLAUDE],
      [key('codex', 'openai', 'https://api.openai.com/v1'), AgentProvider.CODEX],
      [key('grok', 'xai', 'https://api.x.ai/v1'), AgentProvider.GROK],
      [key('kimi', 'moonshot', 'https://api.moonshot.ai/v1'), AgentProvider.KIMI],
      [key('antigravity', 'gemini', 'https://generativelanguage.googleapis.com'), AgentProvider.ANTIGRAVITY],
      [key('dsh', 'deepseek-harness', 'https://api.deepseek.com/anthropic'), AgentProvider.DSH],
    ];
    for (const [credential, expectedDefault] of compatibleKeys) {
      expect(credentialEngines(credential)).toContain(AgentProvider.PI);
      expect(defaultEngineOf(credential)).toBe(expectedDefault);
      expect(isEngineCompatible(AgentProvider.PI, credential)).toBe(true);
    }

    // Cursor API keys and Claude subscription tokens (`sk-ant-oat`) are excluded.
    const cursorKey = key('cursor', 'cursor-api', 'https://api2.cursor.sh');
    const subToken = key('claude', 'anthropic', 'https://api.anthropic.com', true);
    expect(credentialEngines(cursorKey)).toEqual([AgentProvider.CURSOR]);
    expect(isEngineCompatible(AgentProvider.PI, cursorKey)).toBe(false);
    expect(credentialEngines(subToken)).toEqual([AgentProvider.CLAUDE]);
    expect(isEngineCompatible(AgentProvider.PI, subToken)).toBe(false);
    // Runner sign-ins, pools, and OpenCode config never run PI.
    expect(isEngineCompatible(AgentProvider.PI, { kind: 'login', engine: 'claude' })).toBe(false);
    expect(isEngineCompatible(AgentProvider.PI, { kind: 'pool', engine: AgentProvider.CODEX })).toBe(false);
    expect(isEngineCompatible(AgentProvider.PI, { kind: 'opencode' })).toBe(false);
  });

  it('normalizes PI dialect protocols and base URLs per P0 §7.1', () => {
    expect(piDialect('claude')).toBe('anthropic');
    expect(piDialect('dsh')).toBe('anthropic');
    expect(piDialect('codex')).toBe('openai');
    expect(piDialect('grok')).toBe('openai');
    expect(piDialect('kimi')).toBe('openai-compatible');
    expect(piDialect('antigravity')).toBe('gemini');
    expect(piDialect('cursor')).toBeNull();
    expect(piDialect('unknown')).toBeNull();

    expect(PI_DIALECT_API).toEqual({
      anthropic: 'anthropic-messages',
      openai: 'openai-responses',
      'openai-compatible': 'openai-completions',
      gemini: 'google-generative-ai',
    });

    // anthropic-messages appends /v1/messages, so trailing /v1 is stripped while custom prefixes stay.
    expect(piBaseUrl('anthropic', 'https://api.anthropic.com/')).toBe('https://api.anthropic.com');
    expect(piBaseUrl('anthropic', 'https://api.anthropic.com/v1/')).toBe('https://api.anthropic.com');
    expect(piBaseUrl('anthropic', 'https://api.deepseek.com/anthropic/')).toBe('https://api.deepseek.com/anthropic');
    // openai-responses and openai-completions keep /v1.
    expect(piBaseUrl('openai', 'https://api.openai.com/v1/')).toBe('https://api.openai.com/v1');
    expect(piBaseUrl('openai-compatible', 'https://api.moonshot.ai/v1/')).toBe('https://api.moonshot.ai/v1');
    // google-generative-ai expects /v1beta.
    expect(piBaseUrl('gemini', 'https://generativelanguage.googleapis.com')).toBe(
      'https://generativelanguage.googleapis.com/v1beta',
    );
    expect(piBaseUrl('gemini', 'https://generativelanguage.googleapis.com/v1beta/')).toBe(
      'https://generativelanguage.googleapis.com/v1beta',
    );

    expect(piKeyProvider('deepseek')).toBe('orbit-deepseek');
    expect(piKeyModel('deepseek', 'deepseek-chat')).toBe('orbit-deepseek/deepseek-chat');
    expect(piKeyOf('orbit-deepseek/deepseek-chat')).toEqual({ slug: 'deepseek', model: 'deepseek-chat' });
    expect(piKeyOf('anthropic/claude-opus-5')).toBeNull();
  });

  it('enforces all 6 permission modes, avoids Claude root refusal, and describes Orbit sandbox + routine classifier in Auto', () => {
    expect(PI_PERMISSION_MODES).toEqual([
      PermissionMode.DEFAULT,
      PermissionMode.ACCEPT_EDITS,
      PermissionMode.PLAN,
      PermissionMode.AUTO,
      PermissionMode.DONT_ASK,
      PermissionMode.BYPASS,
    ]);
    expect(runtimeApprovalSupport(AgentProvider.PI)).toBe('full');
    expect(autoAvailable(AgentProvider.PI, 'any-model')).toBe(true);

    // Bypass runs cleanly on root runners without falling into Claude Code's root refusal.
    for (const runsAsRoot of [undefined, false, true]) {
      const bypass = derivePermissionSemantics(AgentProvider.PI, PermissionMode.BYPASS, 'claude-opus-5', runsAsRoot);
      expect(bypass).toEqual({
        mode: 'bypassPermissions',
        unapproved: 'allow',
        approvalSupport: 'full',
        honored: true,
      });
    }

    const auto = derivePermissionSemantics(AgentProvider.PI, PermissionMode.AUTO, 'claude-opus-5', true);
    expect(auto).toMatchObject({ mode: 'auto', unapproved: 'allow', approvalSupport: 'full', honored: true });
    expect(auto.note).toMatch(/sandbox/i);
    expect(auto.note).toMatch(/routine classifier/i);
    expect(auto.note).toMatch(/approval card/i);

    expect(derivePermissionSemantics(AgentProvider.PI, PermissionMode.DEFAULT)).toMatchObject({
      unapproved: 'ask', approvalSupport: 'full', honored: true,
    });
    expect(derivePermissionSemantics(AgentProvider.PI, PermissionMode.ACCEPT_EDITS)).toMatchObject({
      unapproved: 'ask', approvalSupport: 'full', honored: true,
    });
    expect(derivePermissionSemantics(AgentProvider.PI, PermissionMode.PLAN)).toMatchObject({
      unapproved: 'deny', approvalSupport: 'full', honored: true,
    });
    expect(derivePermissionSemantics(AgentProvider.PI, PermissionMode.DONT_ASK)).toMatchObject({
      unapproved: 'deny', approvalSupport: 'full', honored: true,
    });

    const invalid = derivePermissionSemantics(AgentProvider.PI, 'not-a-mode');
    expect(invalid).toMatchObject({ unapproved: 'deny', approvalSupport: 'full', honored: false });
    expect(invalid.shortNote).toMatch(/unsupported on Pi/);
  });

  it('uses resident json-rpc transport with SESSION_PI_STEER_V1 gating', () => {
    expect(PROVIDER_TRANSPORTS[AgentProvider.PI]).toBe('json-rpc');
    expect(SESSION_PI_STEER_V1).toBe('session-pi-steer-v1');
    expect(runtimeTakesMidTurnSteer(AgentProvider.PI)).toBe(true);
    expect(supportsMidTurnSteer(AgentProvider.PI)).toBe(false);
    expect(supportsMidTurnSteer(AgentProvider.PI, [SESSION_PI_STEER_V1])).toBe(true);
    expect(supportsTargetBoundCurrentWorkSteer(AgentProvider.PI, [SESSION_CURRENT_WORK_ROUTING_V1])).toBe(false);
    expect(
      supportsTargetBoundCurrentWorkSteer(AgentProvider.PI, [SESSION_CURRENT_WORK_ROUTING_V1, SESSION_PI_STEER_V1]),
    ).toBe(true);
    expect(supportsSteerWithdraw(AgentProvider.PI, [SESSION_PI_STEER_V1])).toBe(false);
  });
});
