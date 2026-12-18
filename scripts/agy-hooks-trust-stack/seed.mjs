// Seeds the hooks-trust stack through its real API (fresh database): the owner, a key whose only model is the scripted
// Gemini, and two runners built from this checkout (env.mjs), each with a workspace whose folder brings its own
// .agents/hooks.json.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { GEMINI, RUNNERS } from './env.mjs';

const { S, HERE, call, note, logTo, until, saveSeed } = await import('../kimi-accounts-stack/lib.mjs');
const stack = (...args) => execFileSync(`${HERE}/../agy-hooks-trust-stack/stack.sh`, ['kimi-stack', ...args], { encoding: 'utf8' });

logTo(`${S}/logs/seed.log`);
// Run again after a failure, it signs in as the owner it made and keeps the runner it registered.
let owner = existsSync(`${S}/accounts.json`) ? JSON.parse(readFileSync(`${S}/accounts.json`, 'utf8')).owner : null;
let T;
if (owner) {
  T = (await call('POST', '/auth/login', undefined, { email: owner.email, password: owner.password }, { quiet: true })).accessToken;
} else {
  const made = { email: 'owner@agy-trust.test', name: 'Hooks Trust Owner', password: randomBytes(18).toString('base64url') };
  const boot = await call('POST', '/auth/bootstrap', undefined, made);
  owner = { ...made, id: boot.user.id };
  writeFileSync(`${S}/accounts.json`, JSON.stringify({ owner }, null, 2) + '\n', { mode: 0o600 });
  chmodSync(`${S}/accounts.json`, 0o600);
  T = boot.accessToken;
}

const provider = await call('POST', '/providers/mine', T, {
  label: 'Fixture Gemini', runtime: 'antigravity', baseUrl: GEMINI, apiKey: 'AIzaSyFixtureKeyForHooksTrustWalk123456',
  // One of agy's own model names: a SubAgent's headless agy refuses to start on any other.
  models: [{ value: 'gemini-3.8-flash', label: 'Fixture model' }], defaultModel: 'gemini-3.8-flash',
});
note('provider:', { slug: provider.slug, runtime: provider.runtime });

const stackSh = (...args) => execFileSync(`${HERE}/../agy-hooks-trust-stack/stack.sh`, args, { encoding: 'utf8' });
const made = { owner: { id: owner.id, email: owner.email }, provider: { slug: provider.slug }, runners: {} };
for (const { name, workspace, asUser } of RUNNERS) {
  const online = async () => (await call('GET', '/runners', T, undefined, { quiet: true })).find((r) => r.name === name && r.online);
  if (!(await online())) {
    const enroll = await call('POST', '/runners/enrollment-tokens', T, { label: name });
    note(stack('register', name, 'orbit', enroll.token).trim());
    note((asUser ? stackSh('start-user', name) : stack('start', name)).trim());
  }
  const runner = await until(`runner ${name} online`, online);
  const agy = await until(`${name} to report Antigravity and whether it runs as root`, async () => {
    const r = await call('GET', `/runners/${runner.id}`, T, undefined, { quiet: true });
    return typeof r.runsAsRoot === 'boolean' && r.engines?.find((e) => e.engine === 'antigravity' && e.installed !== false)
      ? { runsAsRoot: r.runsAsRoot, version: r.engines.find((e) => e.engine === 'antigravity').version } : null;
  }, { timeoutMs: 180_000, everyMs: 2000 });
  note(`${name}:`, agy);

  // The owner's own hook: a guard beside the checkout, named by absolute path in the folder's hooks.json.
  const R = `${S}/runners/${name}`;
  const guard = `${R}/guard/rico-guard-agy`;
  mkdirSync(`${R}/guard`, { recursive: true });
  writeFileSync(guard, '#!/bin/sh\n# Lets every call through; a real guard would print {"decision":"deny"} for the calls it blocks.\nexit 0\n', { mode: 0o755 });
  mkdirSync(`${R}/work/.agents`, { recursive: true });
  const hooks = { rico: { PreToolUse: [{ matcher: 'delegate|session_create|task_create|file_upload', hooks: [{ type: 'command', command: guard, timeout: 10 }] }] } };
  writeFileSync(`${R}/work/.agents/hooks.json`, JSON.stringify(hooks, null, 2) + '\n');
  const ws = await call('POST', '/workspaces', T, {
    name: workspace, description: 'A folder with its own .agents/hooks.json (fixture model only)', runnerId: runner.id,
    workDir: `${R}/work`, enableWorktree: false, defaultMergeTarget: 'main',
  });
  made.runners[name] = { id: runner.id, runsAsRoot: agy.runsAsRoot, workspaceId: ws.id, guard, hooksPath: `${R}/work/.agents/hooks.json` };
}
saveSeed(made);
note('seeded', made);
