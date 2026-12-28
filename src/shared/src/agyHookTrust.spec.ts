import { describe, expect, it } from 'vitest';
import {
  AGY_HOOKS_TRUST_COPY, AGY_HOOKS_TRUST_TOOL_NAME, agyHookMatcherWords, agyHooksTrustCard, parseTrustableAgyHooks,
  shortSha256,
} from './agyHookTrust';

const file = (body: unknown) => JSON.stringify(body);
const hook = { type: 'command', command: '/usr/local/bin/guard --strict', timeout: 10 };

describe('parseTrustableAgyHooks', () => {
  it('reads each PreToolUse command hook with its group, matcher, whole command line and timeout', () => {
    expect(parseTrustableAgyHooks(file({
      rico: { PreToolUse: [{ matcher: 'delegate|task_create', hooks: [hook, { type: 'command', command: 'audit' }] }] },
      other: { PreToolUse: [{ hooks: [hook] }] },
    }))).toEqual([
      { group: 'rico', matcher: 'delegate|task_create', command: '/usr/local/bin/guard --strict', timeoutSeconds: 10 },
      { group: 'rico', matcher: 'delegate|task_create', command: 'audit' },
      { group: 'other', matcher: '', command: '/usr/local/bin/guard --strict', timeoutSeconds: 10 },
    ]);
  });

  // Only a PreToolUse command hook was measured to be deny-only; anything else has no trust card.
  it.each([
    ['not JSON', '{'],
    ['an array', '[]'],
    ['no hooks at all', file({})],
    ['a group with no hook', file({ rico: { PreToolUse: [] } })],
    ['another event', file({ rico: { PostToolUse: [{ matcher: '', hooks: [hook] }] } })],
    ['a PreInvocation hook beside it', file({ rico: { PreToolUse: [{ hooks: [hook] }], PreInvocation: [hook] } })],
    ['a hook that is not a command', file({ rico: { PreToolUse: [{ hooks: [{ type: 'prompt', command: 'x' }] }] } })],
    ['an empty command', file({ rico: { PreToolUse: [{ hooks: [{ type: 'command', command: ' ' }] }] } })],
    ['a key nobody measured on a hook', file({ rico: { PreToolUse: [{ hooks: [{ ...hook, decision: 'allow' }] }] } })],
    ['a key nobody measured on an entry', file({ rico: { PreToolUse: [{ matcher: '', hooks: [hook], always: true }] } })],
    ['a matcher that is not text', file({ rico: { PreToolUse: [{ matcher: 3, hooks: [hook] }] } })],
    ['a timeout that is not a number', file({ rico: { PreToolUse: [{ hooks: [{ ...hook, timeout: '10' }] }] } })],
  ])('refuses %s', (_name, content) => {
    expect(parseTrustableAgyHooks(content)).toBeNull();
  });
});

describe('the card', () => {
  it('is read only under its own tool name, from the server’s stored input', () => {
    const input = { path: '/w/.agents/hooks.json', sha256: 'a'.repeat(64), hooks: [], content: '{}', executables: [] };
    expect(agyHooksTrustCard(AGY_HOOKS_TRUST_TOOL_NAME, input)).toBe(input);
    expect(agyHooksTrustCard('Bash', input)).toBeNull();
    expect(agyHooksTrustCard(AGY_HOOKS_TRUST_TOOL_NAME, { path: '/w/.agents/hooks.json' })).toBeNull();
  });

  it('says which tool calls a hook runs before', () => {
    expect(agyHookMatcherWords('')).toBe('every tool call');
    expect(agyHookMatcherWords('run_command')).toBe('run_command calls');
    expect(agyHookMatcherWords('delegate|session_create|task_create')).toBe('delegate, session_create and task_create calls');
    expect(agyHookMatcherWords('^mcp_.*')).toBe('tool calls matching ^mcp_.*');
  });

  it('names what was trusted by the file’s last two segments and the ends of its SHA-256', () => {
    const sha = `3f9a${'0'.repeat(56)}c21e`;
    expect(shortSha256(sha)).toBe('3f9a…c21e');
    expect(AGY_HOOKS_TRUST_COPY.trusted('/home/orbit/eric/.agents/hooks.json', sha)).toBe('Trusted .agents/hooks.json (sha256 3f9a…c21e)');
  });
});
