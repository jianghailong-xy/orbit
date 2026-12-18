// The second walkthrough on the isolated stack (stack.sh up, seed.mjs): the .agents guard stops something ANOTHER
// session started, and the owner decides on that other session, its parent. Same parts as walkthrough.mjs: the stack's
// web in a browser, a real runner, the installed agy, the scripted Gemini. Screenshots in <stack>/shots/parent/.
//   1  the owner trusts the hooks for an Auto session, which then delegates an Auto SubAgent: the SubAgent still refuses
//      them, files no card, and leaves a line on the session
//   2  the file changes and a session creates an Auto session: its trust card is on the creating session too, and
//      pressed there it releases the created session's held message
//   3  .agents/mcp_config.json alone, which has no card: a SubAgent it stops leaves a line on the parent
//   4  and so does a created session it stops, linked from that line
// From step 2 the parent runs in Bypass, the one mode the guard does not hold the parent itself in.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import './env.mjs';

const { S, WEB, call, login, note, logTo, seed, shotDir, until } = await import('../kimi-accounts-stack/lib.mjs');
const { signedIn, shot } = await import('../kimi-accounts-stack/ui.mjs');

const out = shotDir('parent');
logTo(`${out}/parent-walkthrough.log`);
const T = await login();
const { provider, runners } = seed();
const { workspaceId, hooksPath } = runners['agy-box'];
const work = dirname(dirname(hooksPath));
const mcpConfig = `${dirname(hooksPath)}/mcp_config.json`;
const hooksAside = `${work}/hooks.json.aside`;
const REPLY = 'Hello from the fixture model. Your message was delivered.';

const get = (path) => call('GET', path, T, undefined, { quiet: true });
const idle = (id) => until(`session ${id} to finish its turn`, async () => {
  const s = await get(`/sessions/${id}`);
  return ['AWAITING_INPUT', 'FAILED'].includes(s.status) ? s : null;
}, { timeoutMs: 240_000 });
const trustCard = (id, differs) => until('the trust card', async () =>
  (await get(`/sessions/${id}/approvals?status=PENDING`)).find((a) => a.toolName === 'orbit_agy_hooks_trust' && a.input.sha256 !== differs), { timeoutMs: 240_000 });
// Each run starts with hooks nobody has approved.
const changeHooks = () => {
  const hooks = JSON.parse(readFileSync(hooksPath, 'utf8'));
  hooks.rico.PreToolUse[0].matcher = `delegate|session_create|unused_${Date.now()}`;
  writeFileSync(hooksPath, JSON.stringify(hooks, null, 2) + '\n');
};

// A SubAgent narrower than its parent: the guard holds in Auto.
mkdirSync(`${work}/.claude/agents`, { recursive: true });
writeFileSync(`${work}/.claude/agents/auto-helper.md`, '---\nname: auto-helper\ndescription: Says hello, in Auto.\npermissionMode: auto\n---\nDo what the brief says.\n');
execFileSync('chown', ['-R', 'nobody:nogroup', `${work}/.claude`]);
rmSync(mcpConfig, { force: true });
changeHooks();
const delegate = (description) => `CALL-ORBIT delegate ${JSON.stringify({ description, prompt: 'Say hello.', type: 'auto-helper', model: 'gemini-3.8-flash' })}`;
const createSession = (title) => `CALL-ORBIT session_create ${JSON.stringify({ title, prompt: 'Say hello.', agentId: workspaceId, permissionMode: 'auto', provider: provider.slug })}`;

const { b, page } = await signedIn();
const card = page.locator('.approval-card', { hasText: 'Antigravity found hooks in this folder' });
let turns = 0;
const send = (id, content) => call('POST', `/sessions/${id}/turns`, T, { clientTurnId: `walk-${Date.now()}-${++turns}`, content, intent: 'NEXT_TURN' });
const open = async (id) => {
  for (let tries = 1; ; tries++) {
    try {
      await page.goto(`${WEB}/sessions/${id}`, { waitUntil: 'domcontentloaded' });
      await page.locator('.composer, textarea').first().waitFor({ timeout: 60_000 });
      break;
    } catch (e) {
      if (tries === 4) throw e;
      note(`page load ${tries} failed, loading it again`);
    }
  }
  await page.getByText('Loading your workspace').waitFor({ state: 'detached', timeout: 60_000 });
  await page.waitForTimeout(600);
};
try {
  // 1
  const trusting = (await call('POST', '/sessions', T, {
    workspaceId, provider: provider.slug, permissionMode: 'auto', prompt: delegate('Say hello from a SubAgent'),
  })).id;
  const asked = await trustCard(trusting);
  assert.equal(asked.input.path, hooksPath);
  assert.ok(!asked.subagentRunId, 'the card is the session’s own');
  await open(trusting);
  await card.getByRole('button', { name: 'Review and trust' }).click();
  const ran = await until('the SubAgent to finish', async () =>
    (await get(`/sessions/${trusting}/subagents`)).find((r) => r.status !== 'RUNNING'), { timeoutMs: 240_000 });
  assert.equal(ran.status, 'FAILED', JSON.stringify(ran));
  const hooksLine = page.getByText(/The SubAgent “Say hello from a SubAgent” didn't run: Antigravity refused to start because .*hooks\.json defines hooks/);
  await hooksLine.waitFor({ timeout: 240_000 });
  assert.match(await hooksLine.innerText(), /Trusting this file covers sessions, not SubAgents\./);
  await idle(trusting);
  const cards = (await get(`/sessions/${trusting}/approvals`)).filter((a) => a.toolName === 'orbit_agy_hooks_trust');
  assert.deepEqual(cards.map((a) => [a.id, a.status]), [[asked.id, 'ALLOWED']], 'the SubAgent filed no card');
  assert.equal(await card.count(), 0);
  await hooksLine.scrollIntoViewIfNeeded();
  await shot(page, `${out}/01-subagent-refused-beside-trusted-hooks.png`);
  note('1 PASS: a SubAgent refused the hooks its parent’s owner trusts, and left a line on the parent:', await hooksLine.innerText());

  // 2
  changeHooks();
  const parent = (await call('POST', '/sessions', T, {
    workspaceId, provider: provider.slug, permissionMode: 'bypassPermissions', prompt: createSession('Port the parser'),
  })).id;
  await open(parent);
  const childCard = await trustCard(parent, asked.input.sha256);
  assert.equal(childCard.childSession.title, 'Port the parser');
  const child = childCard.childSession.id;
  assert.notEqual(child, parent);
  // Live, on the page that was open all along: the line arrives, and the card with it.
  await page.getByText(/“Port the parser”, a session this one created, is waiting for you/).waitFor({ timeout: 240_000 });
  await card.getByText('Session · Port the parser').waitFor({ timeout: 30_000 });
  await card.scrollIntoViewIfNeeded();
  await shot(page, `${out}/02-created-sessions-trust-card-on-the-parent.png`);
  assert.equal((await get(`/sessions/${parent}/approvals?status=PENDING`)).length, 1);
  await card.getByRole('button', { name: 'Review and trust' }).click();
  await card.waitFor({ state: 'detached', timeout: 30_000 });
  const answered = await idle(child);
  // agy has 30 s to start, which a host with a stalled disk can miss: the session's own error says so.
  assert.equal(answered.status, 'AWAITING_INPUT', `the created session failed: ${answered.error}`);
  await open(child);
  await page.getByText(REPLY).first().waitFor({ timeout: 60_000 });
  await shot(page, `${out}/03-created-session-answered.png`);
  note('2 PASS: the created session’s trust card was on its creator, and trusting it there released its message');

  // 3: without the hooks.json, which a SubAgent refuses first
  renameSync(hooksPath, hooksAside);
  writeFileSync(mcpConfig, '{"mcpServers":{}}\n');
  await idle(parent);
  await send(parent, delegate('Say hello beside an MCP config'));
  await open(parent);
  const subagentLine = page.getByText(/The SubAgent “Say hello beside an MCP config” didn't run: Antigravity refused to start because .*mcp_config\.json defines MCP servers/);
  await subagentLine.waitFor({ timeout: 240_000 });
  assert.match(await subagentLine.innerText(), /this session is in Bypass, but this SubAgent's type runs with permission checks on/);
  await idle(parent);
  note('3 PASS: a SubAgent the MCP config stopped left a line on its parent:', await subagentLine.innerText());

  // 4
  await send(parent, createSession('Port the lexer'));
  const line = page.locator('.chat-notice', { hasText: '“Port the lexer”, a session this one created, failed' });
  // Four deliveries in a row (the message, the session, its failure, the line), each on this stack's own polling.
  await line.waitFor({ timeout: 300_000 });
  assert.match(await line.innerText(), /mcp_config\.json defines MCP servers/);
  await idle(parent);
  assert.equal(await card.count(), 0, 'an MCP config has no trust card');
  await line.scrollIntoViewIfNeeded();
  await shot(page, `${out}/04-refusals-on-the-parent.png`);
  await line.getByRole('link', { name: 'Open session' }).click();
  await page.locator('[data-run-never-started="PROJECT_CONFIG_REFUSED"]').waitFor({ timeout: 60_000 });
  note('4 PASS: a created session it stopped left a line on its creator, which opens that session');
  note('PARENT WALKTHROUGH PASS');
} catch (e) {
  note('PARENT WALKTHROUGH FAIL', String(e?.stack || e));
  await shot(page, `${out}/failure.png`).catch(() => undefined);
  process.exitCode = 1;
} finally {
  rmSync(mcpConfig, { force: true });
  if (existsSync(hooksAside)) renameSync(hooksAside, hooksPath);
  await b.close();
}
