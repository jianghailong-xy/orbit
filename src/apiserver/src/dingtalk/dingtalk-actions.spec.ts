import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { SessionsService } from '../sessions/sessions.service';
import { DINGTALK_ACTIONS, DINGTALK_ALLOWED_ACTIONS, DINGTALK_INFRASTRUCTURE, DINGTALK_OWNER_ROUTE_SOURCES } from './dingtalk-actions';

// The census of what a DingTalk message may call (docs/design/dingtalk-bot.md §3.3), as feishu-actions.spec.ts is Feishu's:
//
//   (1) every entry of the list names a method that exists, once;
//   (2) every call the module makes on an injected service is on its own machinery or on the list, and the list has
//       nothing the module does not call;
//   (3) DINGTALK_ACTIONS against the code: each handler exists, makes exactly the listed calls, and every listed method
//       is some action's;
//   (4) DINGTALK_ACTIONS against the module's pg specs: a cross-account case for every action, and for nothing else.

const DIR = path.resolve(__dirname, '../../src/dingtalk');
const SERVICES: Record<string, { prototype: object }> = { SessionsService };

const sources = readdirSync(DIR)
  .filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'))
  .map((file) => ({ file, text: readFileSync(path.join(DIR, file), 'utf8') }));

/** `Class.method` of every call on a service a constructor of `whole` injects, in `text`. */
function serviceCalls(whole: string, text = whole): string[] {
  const fields = new Map<string, string>();
  for (const [params] of whole.matchAll(/constructor\([\s\S]*?\)\s*\{/g)) {
    for (const m of params.matchAll(/(?:private|protected|public)\s+(?:readonly\s+)?(\w+)\??:\s*([A-Z]\w+)/g)) fields.set(m[1], m[2]);
  }
  return [...text.matchAll(/this\.(\w+)\.([\w$]+)\s*(?:<[^>]*>)?\s*[(`]/g)]
    .flatMap((m) => (fields.has(m[1]) ? [`${fields.get(m[1])}.${m[2]}`] : []));
}

/** The body of a class's method, up to the next member at its indentation. */
function methodOf(text: string, method: string): string | undefined {
  return new RegExp(`^  (?:private )?async ${method}\\([\\s\\S]*?^  }$`, 'm').exec(text)?.[0];
}

const listed = DINGTALK_ALLOWED_ACTIONS.map((a) => `${a.service}.${a.method}`);
const unique = (values: string[]) => [...new Set(values)].sort();

test('(1) every listed method exists on its service, and is listed once', () => {
  assert.deepEqual(unique(listed), [...listed].sort());
  for (const { service, method, condition } of DINGTALK_ALLOWED_ACTIONS) {
    assert.equal(typeof (SERVICES[service]?.prototype as Record<string, unknown>)?.[method], 'function', `${service}.${method} does not exist`);
    assert.notEqual(condition.trim(), '');
  }
});

test('(2) the module calls nothing outside its own machinery that the list does not name, and the list nothing unused', () => {
  const infrastructure = new Set<string>(DINGTALK_INFRASTRUCTURE);
  const outside = sources.filter(({ file }) => !DINGTALK_OWNER_ROUTE_SOURCES.includes(file))
    .flatMap(({ text }) => serviceCalls(text)).filter((call) => !infrastructure.has(call.split('.')[0]));
  assert.deepEqual(unique(outside), [...listed].sort());
});

test('(3) every action has its handler, which makes exactly the calls it lists', () => {
  for (const { key, handler, calls } of DINGTALK_ACTIONS) {
    const [file, method] = handler.split('#');
    const text = sources.find((s) => s.file === file)?.text ?? '';
    const body = methodOf(text, method);
    assert.ok(body, `${key}: ${handler} does not exist`);
    assert.deepEqual(unique(serviceCalls(text, body).filter((call) => listed.includes(call))), [...calls].sort(), key);
  }
  assert.deepEqual(unique(DINGTALK_ACTIONS.flatMap((a) => [...a.calls])), [...listed].sort());
});

test('(4) every action has its cross-account case, and no case is for an action that is not listed', () => {
  const spec = ['dingtalk-direct.pg.spec.ts', 'dingtalk-alerts.pg.spec.ts', 'dingtalk-group.pg.spec.ts'].map((file) => readFileSync(path.join(DIR, file), 'utf8')).join('\n');
  const cases = [...spec.matchAll(/\[isolation:([\w-]+)\]/g)].map((m) => m[1]);
  assert.deepEqual(unique(cases), DINGTALK_ACTIONS.map((a) => a.key).sort());
});
