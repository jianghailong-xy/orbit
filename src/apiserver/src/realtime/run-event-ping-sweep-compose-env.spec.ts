import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

/**
 * docker-compose.yml maps the host's ORBIT_RUN_EVENT_PING_SWEEP_MODE onto the apiserver's
 * ORBIT_RUN_EVENT_PING_SWEEP, defaulting to on. Same shape as wiki-compose-env.spec.ts for ORBIT_WIKI.
 */

const ROOT = path.resolve(__dirname, '../../../..');

function read(relative: string): string {
  return readFileSync(path.join(ROOT, relative), 'utf8');
}

/** One service's `environment:` mapping, each value as written less its quotes. */
function serviceEnvironment(compose: string, service: string): Map<string, string> {
  const lines = compose.split('\n');
  const start = lines.indexOf(`  ${service}:`, lines.indexOf('services:'));
  assert.ok(start > 0, `docker-compose.yml has no ${service} service`);
  const environment = new Map<string, string>();
  let inEnvironment = false;
  for (const line of lines.slice(start + 1)) {
    if (/^\s*(#|$)/.test(line)) continue;
    if (/^ {0,2}\S/.test(line)) break;
    if (/^ {4}\S/.test(line)) {
      inEnvironment = line.trim() === 'environment:';
      continue;
    }
    const entry = inEnvironment ? /^ {6}([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/.exec(line) : null;
    if (entry) environment.set(entry[1], entry[2].replace(/^"(.*)"$/, '$1'));
  }
  return environment;
}

test("the apiserver's ORBIT_RUN_EVENT_PING_SWEEP comes from ORBIT_RUN_EVENT_PING_SWEEP_MODE, defaulting to on", () => {
  const environment = serviceEnvironment(read('docker-compose.yml'), 'apiserver');
  const value = environment.get('ORBIT_RUN_EVENT_PING_SWEEP');
  assert.ok(value !== undefined, "the apiserver's environment has no ORBIT_RUN_EVENT_PING_SWEEP");
  assert.equal(value, '${ORBIT_RUN_EVENT_PING_SWEEP_MODE:-on}');
});
