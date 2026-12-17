import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

// The architecture overview names every part of the system. Its lists are read here from the files that define
// them, so a Compose service, a directory under src/ or an engine added without a word in docs/architecture.md
// turns the JavaScript and Documentation workflows red instead of leaving the overview behind the code.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => readFileSync(path.join(root, file), 'utf8');

/** The service names under docker-compose.yml's top-level `services:` key. */
export function composeServices(yaml) {
  const lines = yaml.split('\n');
  const start = lines.findIndex((line) => /^services:\s*$/.test(line));
  assert.ok(start >= 0, 'docker-compose.yml has a services: key');
  const names = [];
  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line)) break;
    const match = line.match(/^ {2}([A-Za-z0-9_.-]+):\s*$/);
    if (match) names.push(match[1]);
  }
  return names;
}

/** The display names in ENGINE_CLI_NAMES, one per engine. */
export function engineNames(source) {
  const block = source.match(/export const ENGINE_CLI_NAMES\b[^{]*\{([^}]*)\}/);
  assert.ok(block, 'providerEngines.ts declares ENGINE_CLI_NAMES');
  return [...block[1].matchAll(/\]:\s*'([^']+)'/g)].map((match) => match[1]);
}

/** How many members the AgentProvider enum has. */
export function engineCount(source) {
  const block = source.match(/export enum AgentProvider \{([^}]*)\}/);
  assert.ok(block, 'enums.ts declares AgentProvider');
  return [...block[1].matchAll(/^\s*[A-Z_]+ = '/gm)].length;
}

/** The directories directly under src/ that Git tracks. */
export function sourceDirectories() {
  const files = execFileSync('git', ['ls-files', '-z', '--', 'src'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 });
  return [...new Set(files.split('\0').filter(Boolean).map((file) => file.split('/')[1]).filter(Boolean))].sort();
}

const overview = read('docs/architecture.md');

test('the overview names every Compose service', () => {
  const services = composeServices(read('docker-compose.yml'));
  assert.ok(services.length > 0, 'docker-compose.yml has services');
  const missing = services.filter((name) => !overview.includes(`\`${name}\``));
  assert.deepEqual(missing, [], `Compose services missing from docs/architecture.md: ${missing.join(', ')}`);
});

test('the overview names every directory under src/', () => {
  const missing = sourceDirectories().filter((dir) => !new RegExp(`\`src/${dir}[\`/]`).test(overview));
  assert.deepEqual(missing, [], `src/ directories missing from docs/architecture.md: ${missing.join(', ')}`);
});

test('the overview names every engine', () => {
  const names = engineNames(read('src/shared/src/providerEngines.ts'));
  assert.equal(names.length, engineCount(read('src/shared/src/enums.ts')), 'one display name read per AgentProvider');
  const missing = names.filter((name) => !overview.includes(name));
  assert.deepEqual(missing, [], `engines missing from docs/architecture.md: ${missing.join(', ')}`);
});
