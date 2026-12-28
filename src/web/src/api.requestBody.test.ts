// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseAst } from 'vite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  restartService,
  revokeAdminPreview,
  revokeAdminServiceRoute,
  rollbackService,
  startService,
  stopService,
  stopSubagentRun,
} from './api';

/** What goes over the wire. The page tests mock these functions, so they cannot see it. */
afterEach(() => vi.unstubAllGlobals());

describe('a button that posts no fields sends an empty JSON object', () => {
  it.each([
    ['revokeAdminPreview', () => revokeAdminPreview('a'), '/api/admin/sandboxes/previews/a/revoke'],
    ['startService', () => startService('a'), '/api/services/a/start'],
    ['stopService', () => stopService('a'), '/api/services/a/stop'],
    ['restartService', () => restartService('a'), '/api/services/a/restart'],
    ['rollbackService', () => rollbackService('a'), '/api/services/a/rollback'],
    ['revokeAdminServiceRoute', () => revokeAdminServiceRoute('a'), '/api/admin/services/routes/a/revoke'],
    ['stopSubagentRun', () => stopSubagentRun('a', 'b'), '/api/sessions/a/subagents/b/stop'],
  ])('%s', async (_name, call, url) => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    await call();
    expect(fetch).toHaveBeenCalledTimes(1);
    const [sentUrl, init] = fetch.mock.calls[0]!;
    expect([init.method, sentUrl]).toEqual(['POST', url]);
    expect(JSON.parse(init.body as string)).toEqual({});
  });
});

/** `api` encodes `body` itself, so a string handed to it arrives as a JSON string and the server refuses it. */
describe('no caller hands `api` an encoded body', () => {
  const src = import.meta.dirname;
  const encoded = (value: any): boolean =>
    value.type === 'TemplateLiteral' ||
    (value.type === 'Literal' && typeof value.value === 'string') ||
    (value.type === 'CallExpression' && value.callee.object?.name === 'JSON' && value.callee.property?.name === 'stringify');

  it('in any product source', () => {
    const found: string[] = [];
    let calls = 0;
    for (const file of readdirSync(src, { recursive: true, encoding: 'utf8' })) {
      if (!/\.tsx?$/.test(file) || /\.(test|d)\.tsx?$/.test(file)) continue;
      const text = readFileSync(path.join(src, file), 'utf8');
      const walk = (node: any): void => {
        if (!node || typeof node !== 'object') return;
        if (node.type === 'CallExpression' && node.callee.name === 'api') {
          calls += 1;
          for (const property of node.arguments[1]?.properties ?? []) {
            if (property.key?.name === 'body' && encoded(property.value)) found.push(`${file}:${text.slice(0, property.start).split('\n').length}`);
          }
        }
        for (const child of Object.values(node)) walk(child);
      };
      walk(parseAst(text, { lang: file.endsWith('x') ? 'tsx' : 'ts' }));
    }
    expect(calls).toBeGreaterThan(100);
    expect(found).toEqual([]);
  });
});
