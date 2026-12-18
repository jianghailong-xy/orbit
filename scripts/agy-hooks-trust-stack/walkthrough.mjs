// The hooks-trust walkthrough on the isolated stack (stack.sh up, seed.mjs): a browser on the stack's web, a real
// runner and the installed agy answering from the scripted Gemini. Each step checks the stack's own API as well as
// the page, takes a screenshot into <stack>/shots/walkthrough/, and the run exits 1 if any check fails.
//   1  an Auto session in a folder with .agents/hooks.json: the message is held behind the trust card
//   2  Open file shows the bytes the SHA-256 is of, and decides nothing
//   3  Review and trust: the transcript says what was trusted, the held message is delivered and answered
//   4  a second Auto session in the same folder starts without asking
//   5  the file changes: the next message is held and the card comes back
//   6  Use Bypass for this session: nothing is trusted, the session moves to Bypass and the message is delivered
//   7  .agents/mcp_config.json: the plain refusal, with no trust card, and a card that says Orbit refused and why
//   8  on the runner that runs as root, which Orbit never hands Bypass: the card says so and does not offer it
import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import './env.mjs';

const { S, WEB, call, login, note, logTo, seed, shotDir, until } = await import('../kimi-accounts-stack/lib.mjs');
const { signedIn, shot } = await import('../kimi-accounts-stack/ui.mjs');
const { sendMessage } = await import('../kimi-accounts-stack/flows.mjs');

const out = shotDir('walkthrough');
logTo(`${out}/walkthrough.log`);
const T = await login();
const { provider, runners } = seed();
const { workspaceId, hooksPath } = runners['agy-box'];
assert.equal(runners['agy-box'].runsAsRoot, false);
assert.equal(runners['agy-root'].runsAsRoot, true);
const approvals = (id) => call('GET', `/sessions/${id}/approvals`, T, undefined, { quiet: true });
const session = (id) => call('GET', `/sessions/${id}`, T, undefined, { quiet: true });
const newSession = async (prompt, workspace = workspaceId) =>
  (await call('POST', '/sessions', T, { workspaceId: workspace, provider: provider.slug, permissionMode: 'auto', prompt })).id;
const trustCard = (id) => until('the trust card', async () => (await approvals(id)).find((a) => a.toolName === 'orbit_agy_hooks_trust' && a.status === 'PENDING'));
const idle = (id) => until(`session ${id} to finish its turn`, async () => {
  const s = await session(id);
  return s.status === 'AWAITING_INPUT' ? s : null;
});
const REPLY = 'Hello from the fixture model. Your message was delivered.';

const { b, page } = await signedIn();
const open = async (id) => {
  // Chromium drops every request in flight when a network interface comes or goes (ERR_NETWORK_CHANGED), as Docker
  // makes them do on a shared host, and a page that lost a module never draws: load it again.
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
  // The app's splash fades out over the page it loaded; a shot taken before it is gone has its ghost in it.
  await page.getByText('Loading your workspace').waitFor({ state: 'detached', timeout: 60_000 });
  await page.waitForTimeout(600);
};
const card = page.locator('.approval-card', { hasText: 'Antigravity found hooks in this folder' });
try {
  // 1
  const first = await newSession('Say hello.');
  const asked = await trustCard(first);
  assert.equal(asked.input.path, hooksPath);
  assert.equal((await session(first)).permissionMode, 'auto');
  await open(first);
  await card.waitFor({ timeout: 60_000 });
  assert.equal(await page.getByText(REPLY).count(), 0, 'nothing was delivered while the card is open');
  assert.deepEqual(await card.locator('button').allInnerTexts(), ['Review and trust', 'Open file', 'Use Bypass for this session']);
  await shot(page, `${out}/01-message-held-trust-card.png`);
  note('1 PASS: the message is held behind the trust card, in Auto');

  // 2
  await card.getByRole('button', { name: 'Open file' }).click();
  await card.getByText('"PreToolUse"').waitFor({ timeout: 10_000 });
  assert.equal((await approvals(first)).find((a) => a.id === asked.id).status, 'PENDING');
  await shot(page, `${out}/02-open-file.png`);
  note('2 PASS: Open file shows the file and decides nothing');

  // 3
  await card.getByRole('button', { name: 'Review and trust' }).click();
  await page.getByText(/Trusted \.agents\/hooks\.json \(sha256 [0-9a-f]{4}…[0-9a-f]{4}\)/).waitFor({ timeout: 60_000 });
  await page.getByText(REPLY).first().waitFor({ timeout: 90_000 });
  await idle(first);
  assert.equal((await session(first)).permissionMode, 'auto', 'still Auto');
  await open(first); // the settled page: the stack has no push channel, so the open one lags its own polling
  await page.getByText(/✓ Trusted \.agents\/hooks\.json/).waitFor({ timeout: 60_000 });
  await page.getByText(REPLY).first().waitFor({ timeout: 60_000 });
  await shot(page, `${out}/03-trusted-message-delivered.png`);
  note('3 PASS: trusted, and the held message was delivered and answered in Auto');

  // 4
  const second = await newSession('Say hello again.');
  await idle(second);
  assert.deepEqual((await approvals(second)).map((a) => a.toolName), [], 'the second session was not asked');
  await open(second);
  await page.getByText(REPLY).first().waitFor({ timeout: 60_000 });
  assert.equal(await card.count(), 0);
  await shot(page, `${out}/04-second-session-starts-without-asking.png`);
  note('4 PASS: a second Auto session in the same folder starts without asking');

  // 5
  const hooks = JSON.parse(readFileSync(hooksPath, 'utf8'));
  hooks.rico.PreToolUse[0].matcher += '|run_command';
  writeFileSync(hooksPath, JSON.stringify(hooks, null, 2) + '\n');
  await sendMessage(page, second, 'One more, after the hooks changed.');
  const again = await trustCard(second);
  assert.notEqual(again.input.sha256, asked.input.sha256, 'the card is about the changed file');
  await card.waitFor({ timeout: 60_000 });
  // Past the ten seconds after which a turn that has not started says so: the card is the reason, and says it alone.
  await page.waitForTimeout(12_000);
  assert.equal(await page.getByText('Getting the session ready').count(), 0, 'no "getting ready" notice beside the card');
  await shot(page, `${out}/05-changed-file-asks-again.png`);
  note('5 PASS: the changed file is asked about again, and the message is held');

  // 6
  await card.getByRole('button', { name: 'Use Bypass for this session' }).click();
  await until('the session to move to Bypass and answer', async () => {
    const s = await session(second);
    return s.permissionMode === 'bypassPermissions' && s.status === 'AWAITING_INPUT';
  });
  // The reload that carries the mode follows the turn; once the runner has taken it, Bypass is the session's actual mode.
  await until('the runner to report Bypass as the mode it runs in', async () => (await session(second)).actualPermissionMode === 'bypassPermissions');
  await open(second);
  await page.getByText('One more, after the hooks changed.').waitFor({ timeout: 60_000 });
  assert.equal(await page.getByText(REPLY).count() >= 2, true, 'the held message was answered');
  await shot(page, `${out}/06-use-bypass-for-this-session.png`);
  const third = await newSession('Is the changed file trusted?');
  await call('POST', `/sessions/${third}/approvals/${(await trustCard(third)).id}/decision`, T, { behavior: 'deny' });
  const declined = await until('the declined turn to end', async () => {
    const s = await session(third);
    return ['RUNNING', 'PENDING'].includes(s.status) ? null : s;
  });
  note(`6 PASS: Use Bypass moved that session to Bypass and trusted nothing: a new Auto session is asked again, and a no ends its turn (${declined.status})`);

  // 7
  writeFileSync(`${dirname(hooksPath)}/mcp_config.json`, '{"mcpServers":{}}\n');
  const fourth = await newSession('Say hello with an MCP config in the folder.');
  const refused = await until('the refusal', async () => {
    const s = await session(fourth);
    return ['AWAITING_INPUT', 'FAILED'].includes(s.status) ? s : null;
  });
  assert.deepEqual((await approvals(fourth)).map((a) => a.toolName), [], 'no card for an MCP config');
  await open(fourth);
  await page.getByText(/mcp_config\.json defines MCP servers/).first().waitFor({ timeout: 60_000 });
  assert.equal(await card.count(), 0);
  const refusedCard = page.locator('[data-run-never-started="PROJECT_CONFIG_REFUSED"]');
  await refusedCard.getByText(`Orbit refused to start Antigravity because of ${dirname(hooksPath)}/mcp_config.json`).waitFor({ timeout: 10_000 });
  assert.deepEqual(await refusedCard.locator('button').allInnerTexts(), ['Open the runner'], 'sending it again is not offered');
  await shot(page, `${out}/07-mcp-config-refused-no-trust-card.png`);
  note(`7 PASS: mcp_config.json is refused with no trust option (session ${refused.status})`);

  // 8
  const onRoot = await newSession('Say hello from the root runner.', runners['agy-root'].workspaceId);
  const rootCard = await trustCard(onRoot);
  assert.equal(rootCard.input.bypassUnavailable, true);
  await open(onRoot);
  await card.waitFor({ timeout: 60_000 });
  assert.equal(await card.getByRole('button', { name: 'Use Bypass for this session' }).isDisabled(), true);
  assert.equal(await card.getByRole('button', { name: 'Review and trust' }).isDisabled(), false);
  await card.getByText('This runner runs as root, so its sessions can’t use Bypass.').waitFor({ timeout: 10_000 });
  await assert.rejects(call('POST', `/sessions/${onRoot}/approvals/${rootCard.id}/decision`, T, { behavior: 'deny', useBypass: true }, { quiet: true }),
    (e) => e.status === 400 && /runs as root/.test(e.body));
  await shot(page, `${out}/08-root-runner-bypass-not-offered.png`);
  await card.getByRole('button', { name: 'Review and trust' }).click();
  await page.getByText(REPLY).first().waitFor({ timeout: 90_000 });
  note('8 PASS: on a root runner the card does not offer Bypass and the server refuses it; trusting still delivers the message');
  note('WALKTHROUGH PASS');
} catch (e) {
  note('WALKTHROUGH FAIL', String(e?.stack || e));
  await shot(page, `${out}/failure.png`).catch(() => undefined);
  process.exitCode = 1;
} finally {
  rmSync(`${dirname(hooksPath)}/mcp_config.json`, { force: true });
  await b.close();
}
