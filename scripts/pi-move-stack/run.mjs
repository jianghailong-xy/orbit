// The two live PI moves on the PI move stack (README.md), through the stack's own HTTP API as the owner:
//   same runner : a PI session in ws-a1 is told a code, moved to ws-a2 on the same runner, and asked for it;
//   other runner: a PI session in ws-a1 is told another code, moved to ws-b on the other runner, and asked for it.
// For each it records what the evidence needs in $PI_STACK_DIR/results.json: the session id, PI's --session argv and
// working directory before and after the move, session.jsonl's line count before and after, the user events the
// client sees, the mock model's request and answer after the move, and the answer the session reported.
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, readlinkSync, realpathSync, writeFileSync } from 'node:fs';

const S = process.env.PI_STACK_DIR || '/var/tmp/pi-move-stack';
const env = Object.fromEntries(readFileSync(`${S}/stack.env`, 'utf8').trim().split('\n').map((l) => l.split(/=(.*)/s).slice(0, 2)));
const API = env.PI_STACK_API;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))));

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

async function until(what, fn, timeoutMs = 300_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(2000);
  }
}

const seed = JSON.parse(readFileSync(`${S}/seed.json`, 'utf8'));
const T = (await call('POST', '/auth/login', undefined, { email: seed.owner.email, password: seed.owner.password })).accessToken;

async function events(id) {
  const out = [];
  let after = 0;
  for (;;) {
    const page = await call('GET', `/sessions/${id}/events/page?after=${after}&limit=500`, T);
    const list = page.events ?? [];
    out.push(...list);
    if (!list.length || !page.hasMore) return out;
    after = list.at(-1).seq;
  }
}

// Waits until the session has `count` turn_end events and is idle again.
async function settled(id, count) {
  return until(`${count} settled turns of ${id}`, async () => {
    const s = await call('GET', `/sessions/${id}`, T);
    const evs = await events(id);
    return evs.filter((e) => e.type === 'turn_end').length >= count && s.phase === 'IDLE' ? { session: s, events: evs } : null;
  });
}

// The --session file of the newest launch the session's events record.
const launches = (evs) => evs.filter((e) => e.type === 'system' && e.payload?.subtype === 'launch').map((e) => e.payload.argv);
const sessionArg = (argv) => argv[argv.indexOf('--session') + 1];

// PI's live process running on this --session file: its argv and its working directory.
function piProcess(file) {
  for (const pid of readdirSync('/proc').filter((p) => /^\d+$/.test(p))) {
    let argv;
    try { argv = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean); } catch { continue; }
    const i = argv.indexOf('--session');
    let same = false;
    try { same = i > 0 && realpathSync(argv[i + 1]) === realpathSync(file); } catch { same = false; }
    if (same) return { pid: Number(pid), session: argv[i + 1], cwd: readlinkSync(`/proc/${pid}/cwd`) };
  }
  return null;
}

function sessionFile(file) {
  if (!existsSync(file)) return { file, lines: 0, entries: [] };
  const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
  return { file, lines: lines.length, entries: lines.map((l) => { const e = JSON.parse(l); return { type: e.type, role: e.message?.role, cwd: e.cwd,
    text: JSON.stringify(e.message?.content ?? '').slice(0, 160) }; }) };
}

function mockRequests() {
  const f = `${S}/logs/mock-model.jsonl`;
  return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((m) => m.request) : [];
}

// The workspace directory PI names in the system prompt of a request, if it names one of the stack's.
function promptWorkDir(request) {
  const system = JSON.stringify(request?.system ?? '');
  const m = system.match(new RegExp(`${S.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}/runners/[a-z-]+/work/[a-z0-9-]+`));
  return m ? m[0] : null;
}

const userTexts = (evs) => evs.filter((e) => e.type === 'user').map((e) => e.payload?.text);
const replyTexts = (evs) => evs.filter((e) => e.type === 'assistant').map((e) => e.payload?.text);

async function moveCase(name, to) {
  const code = `PIMOVE-${name.toUpperCase()}-${randomBytes(4).toString('hex').toUpperCase()}`;
  const r = { case: name, code, from: seed.workspaces['ws-a1'], to: seed.workspaces[to], commit: env.PI_STACK_SHA };
  const created = await call('POST', '/sessions', T, {
    workspaceId: seed.workspaces['ws-a1'].id, engine: 'pi', permissionMode: 'bypassPermissions',
    title: `PI move ${name}`, prompt: `Remember this: the code is ${code}. Reply Noted.`,
  });
  r.sessionId = created.id;
  log(name, 'session', created.id, code);
  const first = await settled(created.id, 1);
  const beforeArgv = launches(first.events).at(-1);
  r.before = { launchArgv: beforeArgv, process: piProcess(sessionArg(beforeArgv)), file: sessionFile(sessionArg(beforeArgv)),
    workspaceWorkDir: `${S}/runners/runner-a/work/ws-a1` };
  const beforeRequests = mockRequests();
  r.before.mockRequests = beforeRequests.length;
  r.before.promptWorkDir = promptWorkDir(beforeRequests.at(-1)?.request);
  r.moveAnswer = await call('POST', `/sessions/${created.id}/move`, T, { workspaceId: seed.workspaces[to].id });
  await until(`${created.id} in ${to}`, async () => (await call('GET', `/sessions/${created.id}`, T)).workspaceId === seed.workspaces[to].id);
  const movedSession = await call('GET', `/sessions/${created.id}`, T);
  r.movedSession = { workspaceId: movedSession.workspaceId, assignedRunnerId: movedSession.assignedRunnerId,
    runtimeSessionId: movedSession.runtimeSessionId, seedFromRecord: movedSession.seedFromRecord };
  // What a client is told it may do with the moved session before the next message: the detail and the list row.
  const listed = await call('GET', `/sessions?workspaceId=${seed.workspaces[to].id}&view=all`, T);
  const listRow = (Array.isArray(listed) ? listed : listed.items ?? listed.sessions ?? []).find((x) => x.id === created.id);
  r.capabilitiesAfterMove = { detail: movedSession.capabilities ?? null, list: listRow ? listRow.capabilities ?? null : 'not listed' };
  // A move releases the session, so the next message resumes it, as a client's does.
  await call('POST', `/sessions/${created.id}/resume`, T, { clientTurnId: randomUUID(), content: 'What is the code I gave you earlier?' });
  const second = await settled(created.id, 2);
  const afterArgv = launches(second.events).at(-1);
  r.after = { launchArgv: afterArgv, process: piProcess(sessionArg(afterArgv)), file: sessionFile(sessionArg(afterArgv)),
    workspaceWorkDir: `${S}/runners/${seed.workspaces[to].runner}/work/${to}`,
    beforeFileNow: sessionFile(sessionArg(beforeArgv)).lines };
  const dir = sessionArg(afterArgv).replace(/\/session\.jsonl$/, '');
  r.after.filesInSessionDir = readdirSync(dir).filter((f) => f.startsWith('session.jsonl'));
  r.sameSessionFile = sessionArg(beforeArgv) === sessionArg(afterArgv);
  r.mockAfterMove = mockRequests().slice(r.before.mockRequests).map((m) => ({ at: m.at, reply: m.reply, request: m.request }));
  r.after.promptWorkDir = promptWorkDir(r.mockAfterMove[0]?.request);
  const evs = second.events;
  r.clientUserEvents = userTexts(evs);
  r.assistantReplies = replyTexts(evs);
  r.handoffEvents = evs.filter((e) => e.type === 'system' && e.payload?.subtype === 'session_handoff').map((e) => e.payload);
  r.answer = r.assistantReplies.at(-1);
  r.recalled = typeof r.answer === 'string' && r.answer.includes(code);
  r.codeInPostMoveUserEvent = r.clientUserEvents.at(-1).includes(code);
  r.handoffInClientEvents = r.clientUserEvents.some((t) => typeof t === 'string' && t.includes('Note from Orbit'));
  r.firstRequestAfterMoveHasCode = JSON.stringify(r.mockAfterMove[0]?.request ?? {}).includes(code);
  r.firstRequestAfterMoveHasHandoff = JSON.stringify(r.mockAfterMove[0]?.request ?? {}).includes('Note from Orbit');
  log(name, JSON.stringify({ answer: r.answer, recalled: r.recalled, sameSessionFile: r.sameSessionFile,
    cwdBefore: r.before.process?.cwd, cwdAfter: r.after.process?.cwd,
    promptWorkDirBefore: r.before.promptWorkDir, promptWorkDirAfter: r.after.promptWorkDir, linesBefore: r.before.file.lines, linesAfter: r.after.file.lines,
    canSendAfterMove: { detail: r.capabilitiesAfterMove.detail?.canSend, list: r.capabilitiesAfterMove.list?.canSend },
    handoffEvents: r.handoffEvents.length, handoffInClientEvents: r.handoffInClientEvents,
    firstRequestAfterMoveHasCode: r.firstRequestAfterMoveHasCode, firstRequestAfterMoveHasHandoff: r.firstRequestAfterMoveHasHandoff }));
  return r;
}

// A runner installs PI on its first PI session; until its next engine report says so, a move to it is refused
// ("can't run Pi"). Warm both runners, then wait for each to report PI installed.
for (const [runner, ws] of [['runner-a', 'ws-a1'], ['runner-b', 'ws-b']]) {
  const warm = await call('POST', '/sessions', T, { workspaceId: seed.workspaces[ws].id, engine: 'pi', permissionMode: 'bypassPermissions',
    title: `PI install on ${runner}`, prompt: 'Reply OK.' });
  await settled(warm.id, 1);
  for (let i = 0; ; i++) {
    const r = await call('GET', `/runners/${seed.runners[runner].id}`, T);
    if (r.engines?.some((e) => e.engine === 'pi' && e.installed)) break;
    if (i >= 120) throw new Error(`${runner} never reported PI installed`);
    await sleep(5000);
  }
  log(runner, 'has PI', warm.id);
}

const results = { commit: env.PI_STACK_SHA };
const save = () => writeFileSync(`${S}/results.json`, JSON.stringify(results, null, 2) + '\n');
results.same = await moveCase('same', 'ws-a2');
save();
results.other = await moveCase('other', 'ws-b');
save();
log('results in', `${S}/results.json`);
