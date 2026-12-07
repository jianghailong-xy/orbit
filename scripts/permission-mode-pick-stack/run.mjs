// A mode the owner picks from an app's Mode capsule, on a real stack, in each order the engine's confirmation and the
// runner's setconfig acknowledgement can reach the server (task 356RetMcKYO59ybsCJhwt, project 350NMcNDulzkqRAFFUsXZ).
//
//   node scripts/permission-mode-pick-stack/run.mjs <orbit-binary> <link-gateway-binary> <runner-go-test-binary>
//   (after `bash scripts/worktree-overlay.sh` and `npm run build -w @orbit/apiserver`; the binaries from
//   `go build` in src/runner-go and src/link-gateway, and `go test -c` in src/runner-go)
//
// THE STACK, every piece a real process (as in scripts/owner-secret-e2e/run.mjs):
//   PostgreSQL ..... a disposable postgres:16-alpine, migrated by this branch's `prisma migrate deploy`
//   apiserver ...... `node dist/main.js`, the production AppModule
//   link gateway ... the src/link-gateway binary, plain ws on loopback
//   runner ......... the `orbit` binary built from src/runner-go: `orbit register`, then `orbit run`, in a mount namespace
//                    whose /root/.local/bin is empty, so it cannot find a real Claude Code
//   engine ......... runner-go's scripted fake Claude Code CLI (fake_claude_test.go), the test binary behind a `claude`
//                    shim, answering set_permission_mode as Claude Code 2.1.332 does: a success and a status frame
//
// One Claude session, started in Auto, then the owner's picks through PATCH /sessions/:id/config with the web's
// x-orbit-client header:
//   P1 Default, the engine answering as the real CLI does: the control_response, then a status frame naming the mode
//      (claude_setconfig_real_cli_test.go). The runner flushes its events before it acknowledges the turn, so the
//      server hears the engine's report first.
//   P2 Auto, the status frame before the control_response: the report reaches the server before the ack, every time.
//   P3 Default, the control_response, then the status frame only once the server has the ack: the ack first.
//   E4 no pick: the engine names Plan by itself (a model entering EnterPlanMode), which is the engine's own change.
// Expected: the claim's CLAIM, one OWNER_PICK naming `web` for each of P1–P3, and an ENGINE_REPORT for E4. Prints every
// recorded change and exits 1 when they are not that.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { RunnerMachine, callApi, eventually, freePort, migrate, startApiserver, startPostgres } from '../codex-reset-e2e/harness.mjs';
import { sessionWordSql } from '../lib/session-word.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
const API = path.join(REPO, 'src/apiserver');
const require = createRequire(path.join(API, 'package.json'));
const pg = require('pg');
const { toUuid } = require('@orbit/shared');
const PRISMA = path.join(REPO, 'node_modules/.bin/prisma');
const [BINARY, GATEWAY, FAKE] = process.argv.slice(2, 5).map((p) => path.resolve(p ?? ''));
if (![BINARY, GATEWAY, FAKE].every((p) => existsSync(p))) {
  throw new Error('usage: run.mjs <orbit-binary> <link-gateway-binary> <runner-go-test-binary>');
}
const SCRATCH = process.env.PM_PICK_STACK_KEEP ?? path.join('/tmp', `pm-pick-stack-${process.pid}`);
mkdirSync(SCRATCH, { recursive: true });

const logFile = (name) => {
  const file = path.join(SCRATCH, `${name}.log`);
  writeFileSync(file, '');
  return Object.assign((text) => appendFileSync(file, typeof text === 'string' ? text : text.toString('utf8')), { file });
};
const log = { harness: logFile('harness'), api: logFile('apiserver'), gateway: logFile('gateway'), runner: logFile('runner') };
const say = (line) => { process.stdout.write(`${line}\n`); log.harness(`${line}\n`); };
const teardown = [];

/** The engine's script: one first turn in Auto, then the answers to P1–P3 and the engine's own move (E4). */
const SCRIPT = [
  { await: 'user' },
  { emit: 'system_init', permissionMode: 'auto', version: '2.1.332' },
  { emit: 'replay_user' },
  { emit: 'assistant', text: 'Ready.' },
  { emit: 'result', text: 'Ready.' },
  // P1: as the real CLI answers.
  { await: 'control_request', subtype: 'set_permission_mode' },
  { emit: 'control_response' },
  { emit: 'system_status', permissionMode: 'default' },
  // P2: the report first.
  { await: 'control_request', subtype: 'set_permission_mode' },
  { emit: 'system_status', permissionMode: 'auto' },
  { emit: 'control_response' },
  // P3: the ack first.
  { await: 'control_request', subtype: 'set_permission_mode' },
  { emit: 'control_response' },
  { await: 'release', text: 'p3' },
  { emit: 'system_status', permissionMode: 'default' },
  // E4: the engine's own change.
  { await: 'release', text: 'e4' },
  { emit: 'system_status', permissionMode: 'plan' },
  { await: 'release', text: 'end' },
  { emit: 'eof' },
];

async function main() {
  const baseEnv = { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'production' };
  say(`==> scratch ${SCRATCH}; checkout ${spawnSync('git', ['-C', REPO, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim()}`);
  const database = await startPostgres({ pg, name: `pm-pick-stack-pg-${process.pid}`, log: log.harness });
  teardown.push(() => database.stop());
  migrate({ apiDir: API, prisma: PRISMA, url: database.url, env: baseEnv, log: log.harness });
  const sql = new pg.Client({ connectionString: database.url });
  await sql.connect();
  teardown.push(() => sql.end());

  const apiPort = await freePort();
  const linkPort = await freePort();
  const linkInternalPort = await freePort();
  const linkMetricsPort = await freePort();
  const gatewayToken = randomBytes(24).toString('hex');
  const signing = generateKeyPairSync('ed25519');
  const pem = (key, type) => Buffer.from(key.export({ type, format: 'pem' })).toString('base64');
  const api = await startApiserver({
    apiDir: API, node: process.execPath, port: apiPort, log: log.api,
    env: {
      RUNNER_LINK_SIGNING_KEY: pem(signing.privateKey, 'pkcs8'),
      RUNNER_LINK_URL: `ws://127.0.0.1:${linkPort}`,
      RUNNER_LINK_GATEWAY_TOKEN: gatewayToken,
      RUNNER_LINK_INTERNAL_PORT: String(linkInternalPort),
      ...baseEnv,
      DATABASE_URL: database.url,
      JWT_SECRET: randomBytes(32).toString('hex'),
      PROVIDER_SECRET_KEY: randomBytes(32).toString('base64'),
      CORS_ORIGINS: 'http://127.0.0.1',
      MODEL_CATALOG_URL: 'http://127.0.0.1:9/models.json',
      NO_COLOR: '1',
    },
  });
  teardown.push(() => api.stop());
  const origin = api.origin;

  const gateway = spawn(GATEWAY, [], {
    env: {
      PATH: process.env.PATH, LINK_LISTEN_ADDR: `127.0.0.1:${linkPort}`, LINK_METRICS_ADDR: `127.0.0.1:${linkMetricsPort}`,
      LINK_TLS_MODE: 'off', LINK_API_URL: origin, LINK_GATEWAY_TOKEN: gatewayToken,
      LINK_PUBLIC_KEYS: pem(signing.publicKey, 'spki'), LINK_INTERNAL_API_URLS: `http://127.0.0.1:${linkInternalPort}`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  gateway.stdout.on('data', log.gateway);
  gateway.stderr.on('data', log.gateway);
  teardown.push(() => gateway.kill('SIGTERM'));
  await eventually('the link gateway to be healthy', async () => {
    if (gateway.exitCode !== null) throw new Error(`the gateway exited ${gateway.exitCode}`);
    return (await fetch(`http://127.0.0.1:${linkMetricsPort}/healthz`).catch(() => ({ ok: false }))).ok;
  }, 60_000, 250);

  const owner = await callApi(origin, 'POST', '/auth/bootstrap', {
    body: { email: 'pm-pick-owner@example.invalid', name: 'The owner', password: randomBytes(18).toString('base64url') },
  });
  assert.equal(owner.status, 201, `bootstrap: ${owner.text}`);
  const token = owner.json.accessToken;
  const as = (method, route, body) => callApi(origin, method, route, { token, body });

  // The engine: the scripted fake behind a `claude` shim. Only a session spawn speaks stream-json; the runner's
  // catalogue and slash probes get no answer, as from a CLI that cannot run them.
  const fakeDir = path.join(SCRATCH, 'fake-claude');
  mkdirSync(fakeDir, { recursive: true });
  writeFileSync(path.join(fakeDir, 'script.json'), JSON.stringify(SCRIPT, null, 1));
  const bin = path.join(SCRATCH, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(bin, 'claude'), [
    '#!/bin/sh',
    'case " $* " in',
    '  *" --version "*|*"--input-format stream-json"*) ;;',
    '  *) exit 1 ;;',
    'esac',
    `ORBIT_FAKE_CLAUDE_DIR=${fakeDir} ORBIT_FAKE_CLAUDE_WAIT=15m exec ${FAKE} "$@"`,
    '',
  ].join('\n'));
  chmodSync(path.join(bin, 'claude'), 0o755);
  const release = (name) => writeFileSync(path.join(fakeDir, `release-${name}`), '');

  const enrollment = await as('POST', '/runners/enrollment-tokens', { label: 'pm-pick-runner', ttlHours: 6 });
  assert.equal(enrollment.status, 201, `enrollment token: ${enrollment.text}`);
  const machine = new RunnerMachine({ binary: BINARY, root: path.join(SCRATCH, 'runner'), searchPath: `${bin}:/usr/local/bin:/usr/bin:/bin`, log: log.runner });
  // A refreshable login in the scratch HOME, which the runner reads as signed in; nothing here is a real token.
  mkdirSync(path.join(machine.home, '.claude'), { recursive: true });
  writeFileSync(path.join(machine.home, '.claude', '.credentials.json'), JSON.stringify({
    claudeAiOauth: { accessToken: 'pm-pick-not-a-token', refreshToken: 'pm-pick-not-a-refresh-token', expiresAt: Date.now() + 86_400_000 },
  }), { mode: 0o600 });
  await machine.register({ server: origin, token: enrollment.json.token, name: 'pm-pick-runner' });
  const { rows: [runnerRow] } = await sql.query('SELECT id::text AS id FROM runner WHERE name = $1', ['pm-pick-runner']);
  // `orbit run` in a mount namespace whose /root/.local/bin is empty: the runner looks there for Claude Code too.
  startRunner(machine, BINARY);
  teardown.push(() => machine.stop());
  await eventually('the runner to come online', async () => {
    const { rows: [r] } = await sql.query('SELECT status::text AS status FROM runner WHERE id = $1', [runnerRow.id]);
    return r?.status === 'ONLINE';
  }, 120_000, 500);

  const workDir = path.join(SCRATCH, 'repo');
  mkdirSync(workDir, { recursive: true });
  spawnSync('git', ['init', '-q', '-b', 'main', workDir]);
  spawnSync('git', ['-C', workDir, '-c', 'user.email=pm@example.invalid', '-c', 'user.name=pm', 'commit', '-q', '--allow-empty', '-m', 'init']);
  const ws = await as('POST', '/workspaces', { name: 'Mode pick stack', runnerId: runnerRow.id, workDir });
  assert.equal(ws.status, 201, `workspace: ${ws.text}`);

  const created = await as('POST', '/sessions', { workspaceId: ws.json.id, provider: 'claude', permissionMode: 'auto', prompt: 'Say ready.' });
  assert.ok([200, 201].includes(created.status), `session: ${created.text}`);
  const sessionId = created.json.id;
  const uuid = toUuid(sessionId);
  say(`==> session ${sessionId} (${uuid})`);
  await eventually('the first turn to finish', async () => {
    const { rows: [s] } = await sql.query(`SELECT ${sessionWordSql('session')} AS status, error FROM session WHERE id = $1`, [uuid]);
    if (s && ['FAILED', 'INTERRUPTED', 'CANCELLED'].includes(s.status)) throw new Error(`the session ended ${s.status}: ${s.error}`);
    return s?.status === 'AWAITING_INPUT';
  }, 180_000, 500);

  const actual = async () => (await sql.query('SELECT actual_permission_mode AS m FROM session WHERE id = $1', [uuid])).rows[0].m;
  const reports = async () => (await sql.query(
    `SELECT count(*)::int AS n FROM run_event WHERE session_id = $1 AND type = 'system' AND payload->>'subtype' = 'agent_tools'`, [uuid])).rows[0].n;
  /** Wait until the runner has acknowledged the newest setconfig: its log line says so. */
  const acknowledged = (n) => eventually(`the runner to acknowledge setconfig ${n}`, async () => {
    const lines = readFileSync(log.runner.file, 'utf8').split('\n').filter((l) => l.includes('— setconfig:'));
    return lines.length >= n;
  }, 60_000, 200);
  const pick = async (mode) => {
    const res = await fetch(`${origin}/api/sessions/${sessionId}/config`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, 'x-orbit-client': 'web/1.0' },
      body: JSON.stringify({ permissionMode: mode }),
    });
    assert.equal(res.status, 200, `PATCH config ${mode}: ${await res.text()}`);
  };

  say('==> P1 Default: control_response, then the status frame (the real CLI\'s order)');
  await pick('default');
  await acknowledged(1);
  await eventually('the mode running to be Default', async () => (await actual()) === 'default', 30_000, 200);
  say('==> P2 Auto: the status frame before the control_response');
  await pick('auto');
  await acknowledged(2);
  await eventually('the mode running to be Auto', async () => (await actual()) === 'auto', 30_000, 200);
  say('==> P3 Default: the ack, then (once the server has it) the status frame');
  const reportsBefore = await reports();
  await pick('default');
  await acknowledged(3);
  await eventually('the ack to be recorded', async () => (await actual()) === 'default', 30_000, 200);
  release('p3');
  await eventually('the status frame after the ack to arrive', async () => (await reports()) > reportsBefore, 30_000, 200);
  say('==> E4 the engine enters Plan by itself');
  release('e4');
  await eventually('the mode running to be Plan', async () => (await actual()) === 'plan', 30_000, 200);

  const { rows } = await sql.query(
    `SELECT seq, from_mode, to_mode, cause, client FROM session_permission_mode_change WHERE session_id = $1 ORDER BY seq`, [uuid]);
  const { rows: events } = await sql.query(
    `SELECT seq, payload->>'subtype' AS subtype, payload->'agentTools'->>'permissionMode' AS mode
       FROM run_event WHERE session_id = $1 AND type = 'system' AND payload->>'subtype' = 'agent_tools' ORDER BY seq`, [uuid]);
  say('==> the engine\'s mode reports (agent_tools events):');
  for (const e of events) say(`   event ${e.seq}  ${e.mode}`);
  say('==> session_permission_mode_change:');
  for (const r of rows) say(`   ${r.seq}  ${r.from_mode ?? '—'} → ${r.to_mode}  ${r.cause}${r.client ? `  client=${r.client}` : ''}`);
  const detail = await as('GET', `/sessions/${sessionId}`);
  say(`==> GET /sessions/:id permissionModeChanges: ${JSON.stringify((detail.json?.permissionModeChanges ?? []).map((c) => [c.toMode, c.cause, c.client]))}`);
  release('end');

  const got = rows.map((r) => `${r.to_mode} ${r.cause} ${r.client ?? ''}`.trim());
  const want = ['auto CLAIM', 'default OWNER_PICK web', 'auto OWNER_PICK web', 'default OWNER_PICK web', 'plan ENGINE_REPORT'];
  if (JSON.stringify(got) === JSON.stringify(want)) {
    say('RESULT: each pick is one OWNER_PICK naming web, whichever arrived first; the engine\'s own move is ENGINE_REPORT');
    return 0;
  }
  say(`RESULT: MISMATCH\n   want ${JSON.stringify(want)}\n   got  ${JSON.stringify(got)}`);
  return 1;
}

/** `orbit run` under unshare, with RunnerMachine's own environment and logging. */
function startRunner(machine, binary) {
  machine.starts += 1;
  machine.log(`\n==> orbit run (start ${machine.starts}, own mount namespace)\n`);
  const child = spawn('unshare', ['-m', '--propagation', 'private', 'sh', '-c',
    'if [ -d /root/.local/bin ]; then mount -t tmpfs tmpfs /root/.local/bin; fi; exec "$0" run', binary],
  { env: machine.env, cwd: machine.work, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (chunk) => machine.log(chunk));
  child.stderr.on('data', (chunk) => machine.log(chunk));
  machine.exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  machine.child = child;
  machine.paused = false;
}

let code = 1;
try {
  code = await main();
} catch (error) {
  say(`FAILED: ${error.stack ?? error}`);
  code = 1;
} finally {
  for (const step of teardown.reverse()) await Promise.resolve().then(step).catch(() => undefined);
}
say(`logs: ${SCRATCH}`);
process.exit(code);
