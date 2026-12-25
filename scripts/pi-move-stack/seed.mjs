// Seeds the PI move stack through its own API (fresh database): the owner, runner-a with workspaces ws-a1 and ws-a2,
// runner-b with ws-b. Writes $PI_STACK_DIR/seed.json (0600: it holds the owner's password).
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const S = process.env.PI_STACK_DIR || '/var/tmp/pi-move-stack';
const HERE = new URL('.', import.meta.url).pathname;
const env = Object.fromEntries(readFileSync(`${S}/stack.env`, 'utf8').trim().split('\n').map((l) => l.split(/=(.*)/s).slice(0, 2)));
const API = env.PI_STACK_API;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(method, path, token, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${text.slice(0, 800)}`);
  return text ? JSON.parse(text) : undefined;
}

const owner = { email: 'owner@pi-move.test', name: 'PI Move Owner', password: randomBytes(18).toString('base64url') };
const boot = await call('POST', '/auth/bootstrap', undefined, owner);
const T = boot.accessToken;
const seed = { owner: { ...owner, id: boot.user.id }, runners: {}, workspaces: {} };
const save = () => writeFileSync(`${S}/seed.json`, JSON.stringify(seed, null, 2) + '\n', { mode: 0o600 });

for (const [name, workspaces] of [['runner-a', ['ws-a1', 'ws-a2']], ['runner-b', ['ws-b']]]) {
  const enroll = await call('POST', '/runners/enrollment-tokens', T, { label: name });
  execFileSync(`${HERE}/stack.sh`, ['register', name, enroll.token, ...workspaces], { stdio: 'inherit' });
  execFileSync(`${HERE}/stack.sh`, ['start', name], { stdio: 'inherit' });
  let runner;
  for (let i = 0; i < 120 && !runner; i++) {
    runner = (await call('GET', '/runners', T)).find((r) => r.name === name && r.online);
    if (!runner) await sleep(2000);
  }
  if (!runner) throw new Error(`${name} did not come online`);
  seed.runners[name] = { id: runner.id };
  for (const ws of workspaces) {
    const created = await call('POST', '/workspaces', T, {
      name: ws, runnerId: runner.id, workDir: `${S}/runners/${name}/work/${ws}`, enableWorktree: false, defaultMergeTarget: 'main',
    });
    seed.workspaces[ws] = { id: created.id, name: ws, runner: name };
  }
  save();
}
console.log(JSON.stringify({ runners: seed.runners, workspaces: seed.workspaces }, null, 2));
