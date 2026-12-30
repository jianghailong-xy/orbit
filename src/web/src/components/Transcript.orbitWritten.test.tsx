import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SessionSandboxesCtx, Transcript, type RunEvent } from './Transcript';
import { orbitWrittenName } from './OrbitEventLine';
import { parseOrbitWrittenNotice, shortSandboxImage, type SandboxLiveStatus } from '../lib/orbitWrittenNotice';
import { routeId } from '../lib/idCodec';

/**
 * A turn Orbit wrote in words of its own is nobody's message (owner 2026-12-05, after the orphan
 * sweep's notice drew on the reader's side). The server marks its echo `authoredByOrbit` by the turn's
 * key (apiserver orbit-message.ts); a turn no card or line of its own knows is then rendered as a
 * compact left-aligned Orbit system card, never the reader's bubble. Recognised notices (sandbox
 * lifecycle, unreachable reply files) render with a human-readable title, summary, semantic tone
 * and structured facts instead of raw UUIDs, image digests or second-person agent instructions.
 */

const SANDBOX_RUNNING = 'Sandbox a0c354d6-fe4a-4421-a843-d7f60b9054d5 is running, 10.66.0.3:30500/orbit-sandbox@sha256:afc5 '
  + '(sha256:afc5), until 2026-12-05T16:14:09.507Z. Its checkout is in /work. It waited 2 min for room.';
const SANDBOX_QUEUED = 'Sandbox 76985d3b-6fbb-4c6a-93ad-090e959c944e is queued: Orbit Cloud has no room for it right now. '
  + 'Position 1. It starts when room frees, and you are told.';
const SANDBOX_TTL = 'Sandbox 34sbx123 stops at 2026-12-05T17:00:00.000Z, in 10 min, when its TTL runs out. Its files are kept.';
const SANDBOX_IDLE = 'Sandbox 34sbx123 has been idle since 2026-12-05T16:00:00.000Z: no command runs in it. '
  + 'It stops at 2026-12-05T16:30:00.000Z, in 5 min, unless something runs in it. Its files are kept.';
const SANDBOX_OOM = 'Sandbox 34sbx123 ran out of memory at 4 GiB and stopped; its files are kept. '
  + 'Wake it with more cpu (sandbox_wake cpu): memory follows CPU at 2 GiB per core.';
const SANDBOX_FAILED = 'Sandbox 34sbx123 failed: image pull timed out after 5 minutes.';
const SANDBOX_NO_CAPACITY = 'Sandbox 34sbx123 was not woken: Orbit Cloud has no room for it, and nothing was stopped to make room.';

const REPLY_FILE_MISSING = '[Orbit: your last reply linked a file the user cannot open: `../DESIGN.md` does not exist. '
  + 'Only a file inside `/work` is attached: copy it into one of them and link the copy. Do it now, then reply '
  + 'with the corrected links only: do not repeat the rest of your reply.]';
const REPLY_FILE_MULTI = '[Orbit: your last reply linked a file the user cannot open: `/tmp/a.png` is outside the directories '
  + 'a reply can link from; `missing.png` does not exist. Only a file inside `/work` is attached.]';

const ORPHAN = '[Nobody has this: a pending item of task “Fix the claim”]\n\n'
  + 'Task “Fix the claim” has a running session. It has reported no progress since 2026-12-04T11:10:54.086Z.\n'
  + 'Nobody can move it now.';

const GENERIC = '[Orbit] Scheduled maintenance finished on orbit-ws01.';
const RUNNER_UPDATE = '[Orbit] The runner update interrupted this turn; continue.';

const event = (text: string, authoredByOrbit: boolean): RunEvent => ({
  seq: 7,
  type: 'user',
  turnId: 'turn-1',
  ts: '2026-12-05T15:16:33.486Z',
  payload: { text, ...(authoredByOrbit ? { authoredByOrbit: true } : {}) },
});

describe('a turn Orbit wrote in words of its own', () => {
  it('draws a sandbox running notice as a structured Sandbox running card without dumping UUIDs or digests in the header', () => {
    const html = renderToStaticMarkup(<Transcript events={[event(SANDBOX_RUNNING, true)]} />);

    expect(html).toContain('data-orbit-event-kind="sandbox"');
    expect(html).toContain('data-orbit-event-tone="ok"');
    expect(html).toContain('<span class="bgwake-title">Sandbox running</span>');
    expect(html).toContain('<span class="bgwake-name">orbit-sandbox · until ');
    expect(html).not.toContain('<span class="bgwake-name">orbit-sandbox · until 2026-12-05T');
    expect(html).not.toContain('<span class="bgwake-name">Sandbox a0c354d6');
    expect(html).toContain('orbitwake-facts');
    expect(html).toContain('/work');
    expect(html).toContain('2 min for room');
    expect(html).toContain('What the agent read');
    expect(html).not.toContain('chat-user');
  });

  it('draws a sandbox queued notice cleanly with its queue position', () => {
    const html = renderToStaticMarkup(<Transcript events={[event(SANDBOX_QUEUED, true)]} />);

    expect(html).toContain('data-orbit-event-kind="sandbox"');
    expect(html).toContain('data-orbit-event-tone="neutral"');
    expect(html).toContain('<span class="bgwake-title">Sandbox queued</span>');
    expect(html).toContain('<span class="bgwake-name">Position 1 · waiting for room</span>');
    expect(html).not.toContain('chat-user');
  });

  it('draws an unreachable reply-file wake in human language without raw backticks or second-person prompt prose', () => {
    const html = renderToStaticMarkup(<Transcript events={[event(REPLY_FILE_MISSING, true)]} />);

    expect(html).toContain('data-orbit-event-kind="reply-file"');
    expect(html).toContain('data-orbit-event-tone="warn"');
    expect(html).toContain('<span class="bgwake-title">Reply link couldn’t be attached</span>');
    expect(html).toContain('<span class="bgwake-name">../DESIGN.md · file not found</span>');
    expect(html).toContain('Orbit asked the agent to copy and re-link');
    expect(html).toContain('What the agent read');
    expect(html).not.toContain('chat-user');
  });

  it('draws an uncarded legacy orphan notice with warning tone and clean unwrapped heading', () => {
    const html = renderToStaticMarkup(<Transcript events={[event(ORPHAN, true)]} />);

    expect(html).toContain('data-orbit-event-kind="orbit"');
    expect(html).toContain('data-orbit-event-tone="warn"');
    expect(html).toContain('<span class="bgwake-title">From Orbit</span>');
    expect(html).toContain('<span class="bgwake-name">Nobody has this: a pending item of task “Fix the claim”</span>');
    expect(html).toContain('What the agent read');
    expect(html).not.toContain('chat-user');
  });

  it('draws an unrecognised Orbit-written turn as a neutral From Orbit card', () => {
    const html = renderToStaticMarkup(<Transcript events={[event(GENERIC, true)]} />);

    expect(html).toContain('data-orbit-event-kind="orbit"');
    expect(html).toContain('data-orbit-event-tone="neutral"');
    expect(html).toContain('<span class="bgwake-title">From Orbit</span>');
    expect(html).toContain('<span class="bgwake-name">Scheduled maintenance finished on orbit-ws01.</span>');
    expect(html).not.toContain('chat-user');
  });

  it('leaves the same words the reader’s bubble when the server does not say Orbit wrote them', () => {
    const html = renderToStaticMarkup(<Transcript events={[event(SANDBOX_RUNNING, false)]} />);

    expect(html).toContain('chat-user');
    expect(html).not.toContain('Sandbox running');
    expect(html).not.toContain('From Orbit');
  });

  it('keeps a turn the reader attached something to as their bubble', () => {
    const withFile: RunEvent = {
      ...event(SANDBOX_RUNNING, true),
      payload: { text: SANDBOX_RUNNING, authoredByOrbit: true, attachments: [{ id: 'a1', mime: 'image/png' }] },
    };
    expect(renderToStaticMarkup(<Transcript events={[withFile]} />)).toContain('chat-user');
  });

  it('parses every sandbox lifecycle variant and multi-file reply wake cleanly', () => {
    const fmt = () => '5:00 PM';
    expect(shortSandboxImage('10.66.0.3:30500/orbit-sandbox@sha256:afc5 (sha256:afc5)')).toBe('orbit-sandbox');
    expect(shortSandboxImage('postgres:17 (sha256:deadbeef)')).toBe('postgres:17');

    expect(parseOrbitWrittenNotice(SANDBOX_TTL, fmt)).toMatchObject({
      title: 'Sandbox stopping soon',
      summary: 'in 10 min · files kept',
      tone: 'warn',
    });
    expect(parseOrbitWrittenNotice(SANDBOX_IDLE, fmt)).toMatchObject({
      title: 'Sandbox idle',
      summary: 'stops in 5 min · files kept',
      tone: 'warn',
    });
    expect(parseOrbitWrittenNotice(SANDBOX_OOM, fmt)).toMatchObject({
      title: 'Sandbox out of memory',
      summary: 'stopped at 4 GiB · files kept',
      tone: 'error',
    });
    expect(parseOrbitWrittenNotice(SANDBOX_FAILED, fmt)).toMatchObject({
      title: 'Sandbox failed',
      summary: 'image pull timed out after 5 minutes',
      tone: 'error',
    });
    expect(parseOrbitWrittenNotice(SANDBOX_NO_CAPACITY, fmt)).toMatchObject({
      title: 'Sandbox not woken',
      tone: 'error',
    });
    expect(parseOrbitWrittenNotice(REPLY_FILE_MULTI, fmt)).toMatchObject({
      title: 'Reply link couldn’t be attached',
      summary: '2 files couldn’t be attached',
      tone: 'warn',
    });
  });

  it('reconciles a Sandbox running notice against live sandbox state once stopped, deleted, or failed', () => {
    const androidRunning =
      'Sandbox 75CHP4WrmhsOyviO4Mp58v is running, 10.66.0.3:30500/orbit-android-api36-phone@sha256:495b '
      + '(sha256:495b), until 2026-12-08T09:21:00.000Z.';

    // Ephemeral Android sandbox stopped by agent (state transitions to PURGED).
    const androidStopped = new Map<string, SandboxLiveStatus>([
      ['75CHP4WrmhsOyviO4Mp58v', { state: 'PURGED', kind: 'ANDROID', stopReason: 'AGENT' }],
    ]);
    const androidHtml = renderToStaticMarkup(
      <SessionSandboxesCtx.Provider value={androidStopped}>
        <Transcript events={[event(androidRunning, true)]} />
      </SessionSandboxesCtx.Provider>,
    );
    expect(androidHtml).toContain('data-orbit-event-tone="neutral"');
    expect(androidHtml).toContain('<span class="bgwake-title">Sandbox stopped</span>');
    expect(androidHtml).toContain('<span class="bgwake-name">orbit-android-api36-phone · stopped by an agent</span>');
    expect(androidHtml).not.toContain('Sandbox running');
    expect(androidHtml).not.toContain('<dt>Runs until</dt>');
    expect(androidHtml).toContain('Stopped: stopped by an agent · device discarded');

    // Still running stays green Sandbox running.
    const stillRunning = new Map<string, SandboxLiveStatus>([
      ['75CHP4WrmhsOyviO4Mp58v', { state: 'RUNNING', kind: 'ANDROID', stopReason: null }],
    ]);
    const runningHtml = renderToStaticMarkup(
      <SessionSandboxesCtx.Provider value={stillRunning}>
        <Transcript events={[event(androidRunning, true)]} />
      </SessionSandboxesCtx.Provider>,
    );
    expect(runningHtml).toContain('data-orbit-event-tone="ok"');
    expect(runningHtml).toContain('<span class="bgwake-title">Sandbox running</span>');

    // Legacy UUID in notice matches base62 public id in live sandbox map.
    const linuxPublicId = routeId('a0c354d6-fe4a-4421-a843-d7f60b9054d5')!;
    const linuxStopped = new Map<string, SandboxLiveStatus>([
      [linuxPublicId, { state: 'STOPPED', kind: 'LINUX', stopReason: 'IDLE' }],
    ]);
    const linuxHtml = renderToStaticMarkup(
      <SessionSandboxesCtx.Provider value={linuxStopped}>
        <Transcript events={[event(SANDBOX_RUNNING, true)]} />
      </SessionSandboxesCtx.Provider>,
    );
    expect(linuxHtml).toContain('data-orbit-event-tone="neutral"');
    expect(linuxHtml).toContain('<span class="bgwake-title">Sandbox stopped</span>');
    expect(linuxHtml).toContain('<span class="bgwake-name">orbit-sandbox · idle for 15 minutes</span>');

    // Windows: discarded on stop, its files deleted; a reset (no stop reason) reads Resetting, on Android too.
    const windowsRunning =
      'Sandbox 75CHP4WrmhsOyviO4Mp58v is running, registry.example/orbit/windows@sha256:cccc '
      + '(sha256:cccc), until 2026-12-08T09:21:00.000Z.';
    const at = () => '5:00 PM';
    expect(
      parseOrbitWrittenNotice(windowsRunning, at, () => ({ state: 'PURGED', kind: 'WINDOWS', stopReason: 'TTL' })),
    ).toMatchObject({ title: 'Sandbox stopped', summary: 'orbit/windows · its time ran out', tone: 'neutral' });
    expect(
      parseOrbitWrittenNotice(windowsRunning, at, () => ({ state: 'PURGED', kind: 'WINDOWS', stopReason: 'TTL' }))?.facts?.[0],
    ).toEqual({ label: 'Status', value: 'Stopped: its time ran out · files deleted' });
    expect(
      parseOrbitWrittenNotice(windowsRunning, at, () => ({ state: 'PURGED', kind: 'MACOS', stopReason: null }))?.facts?.[0],
    ).toEqual({ label: 'Status', value: 'Stopped · files deleted' });
    for (const kind of ['WINDOWS', 'MACOS', 'ANDROID'] as const) {
      expect(
        parseOrbitWrittenNotice(windowsRunning, at, () => ({ state: 'STOPPING', kind, stopReason: null })),
      ).toMatchObject({ title: 'Sandbox resetting' });
    }
    expect(
      parseOrbitWrittenNotice(windowsRunning, at, () => ({ state: 'STOPPING', kind: 'WINDOWS', stopReason: 'AGENT' })),
    ).toMatchObject({ title: 'Sandbox stopping' });

    // Linux deleted, stopping, and failed variants.
    const fmt = () => '5:00 PM';
    expect(
      parseOrbitWrittenNotice(SANDBOX_RUNNING, fmt, () => ({ state: 'PURGED', kind: 'LINUX', stopReason: 'OWNER' })),
    ).toMatchObject({ title: 'Sandbox deleted', summary: 'orbit-sandbox', tone: 'neutral' });
    expect(
      parseOrbitWrittenNotice(SANDBOX_RUNNING, fmt, () => ({ state: 'STOPPING', kind: 'LINUX', stopReason: 'AGENT' })),
    ).toMatchObject({ title: 'Sandbox stopping', summary: 'orbit-sandbox', tone: 'neutral' });
    expect(
      parseOrbitWrittenNotice(SANDBOX_RUNNING, fmt, () => ({ state: 'CANCELLED', kind: 'LINUX', stopReason: 'AGENT' })),
    ).toMatchObject({ title: 'Sandbox cancelled', summary: 'orbit-sandbox · stopped by an agent', tone: 'neutral' });
    expect(
      parseOrbitWrittenNotice(SANDBOX_RUNNING, fmt, () => ({ state: 'FAILED', kind: 'LINUX', failure: 'STARTING: pod evicted.' })),
    ).toMatchObject({ title: 'Sandbox failed', summary: 'orbit-sandbox · pod evicted', tone: 'error' });
  });

  it('reconciles a Sandbox queued notice against live sandbox state once it leaves the queue', () => {
    const queuedPublicId = routeId('76985d3b-6fbb-4c6a-93ad-090e959c944e')!;

    // Still queued stays Sandbox queued.
    const stillQueued = new Map<string, SandboxLiveStatus>([
      [queuedPublicId, { state: 'QUEUED', kind: 'LINUX', stopReason: null }],
    ]);
    const queuedHtml = renderToStaticMarkup(
      <SessionSandboxesCtx.Provider value={stillQueued}>
        <Transcript events={[event(SANDBOX_QUEUED, true)]} />
      </SessionSandboxesCtx.Provider>,
    );
    expect(queuedHtml).toContain('<span class="bgwake-title">Sandbox queued</span>');
    expect(queuedHtml).toContain('<span class="bgwake-name">Position 1 · waiting for room</span>');

    // Left the queue and starting matches the live Sandboxes panel instead of staying stale as Queued.
    const starting = new Map<string, SandboxLiveStatus>([
      [queuedPublicId, { state: 'STARTING', kind: 'LINUX', stopReason: null }],
    ]);
    const startingHtml = renderToStaticMarkup(
      <SessionSandboxesCtx.Provider value={starting}>
        <Transcript events={[event(SANDBOX_QUEUED, true)]} />
      </SessionSandboxesCtx.Provider>,
    );
    expect(startingHtml).toContain('data-orbit-event-tone="neutral"');
    expect(startingHtml).toContain('<span class="bgwake-title">Sandbox starting</span>');
    expect(startingHtml).toContain('<span class="bgwake-name">Left queue · starting</span>');
    expect(startingHtml).not.toContain('Sandbox queued');
    expect(startingHtml).not.toContain('<dt>Queue position</dt>');

    const fmt = () => '5:00 PM';
    expect(
      parseOrbitWrittenNotice(SANDBOX_QUEUED, fmt, () => ({ state: 'UNPACKING', kind: 'LINUX' })),
    ).toMatchObject({ title: 'Sandbox starting', summary: 'Left queue · starting', tone: 'neutral' });
    expect(
      parseOrbitWrittenNotice(SANDBOX_QUEUED, fmt, () => ({ state: 'WAKING', kind: 'LINUX' })),
    ).toMatchObject({ title: 'Sandbox waking', summary: 'Left queue · waking', tone: 'neutral' });
    expect(
      parseOrbitWrittenNotice(SANDBOX_QUEUED, fmt, () => ({ state: 'SEEDING', kind: 'LINUX' })),
    ).toMatchObject({ title: 'Sandbox copying checkout', summary: 'Left queue · copying checkout', tone: 'neutral' });
    expect(
      parseOrbitWrittenNotice(SANDBOX_QUEUED, fmt, () => ({ state: 'RUNNING', kind: 'LINUX' })),
    ).toMatchObject({ title: 'Sandbox running', summary: 'Left queue · running', tone: 'ok' });
    expect(
      parseOrbitWrittenNotice(SANDBOX_QUEUED, fmt, () => ({ state: 'STOPPED', kind: 'LINUX', stopReason: 'OWNER' })),
    ).toMatchObject({ title: 'Sandbox stopped', summary: 'Left queue · stopped by you', tone: 'neutral' });
    expect(
      parseOrbitWrittenNotice(SANDBOX_QUEUED, fmt, () => ({ state: 'CANCELLED', kind: 'LINUX', stopReason: 'OWNER' })),
    ).toMatchObject({ title: 'Sandbox cancelled', summary: 'Left queue · stopped by you', tone: 'neutral' });
    expect(
      parseOrbitWrittenNotice(SANDBOX_QUEUED, fmt, () => ({ state: 'FAILED', kind: 'LINUX', failure: 'SANDBOX_NO_CAPACITY: too large.' })),
    ).toMatchObject({ title: 'Sandbox failed', summary: 'too large', tone: 'error' });
  });

  it('names an unparsed line by the first line, less the frame Orbit’s words open with', () => {
    expect(orbitWrittenName(ORPHAN)).toBe('Nobody has this: a pending item of task “Fix the claim”');
    expect(orbitWrittenName('From Orbit · handoff note\n\nThe owner is handing this project over.')).toBe('handoff note');
    expect(orbitWrittenName(RUNNER_UPDATE)).toBe('The runner update interrupted this turn; continue.');
    expect(orbitWrittenName(SANDBOX_RUNNING)).toBe(SANDBOX_RUNNING);
  });
});

describe('a Sandbox running notice, opened (board sandbox-running-notice)', () => {
  const PINNED = 'Sandbox 5NGGsKsrfBiukDGWGjLTcY is running, 10.66.0.3:30500/orbit-sandbox@sha256:'
    + '68ecb629791cf3df178edeb8b9dd4b5254b988b6aacaaeb24f615e850eec8577, until 2026-12-16T10:35:15.415Z. It waited 27 s for room.';
  const fmt = () => '6:35 PM';
  const now = Date.parse('2026-12-16T02:36:00.000Z');

  it('puts the wait on the line, and the time left, the short digest and the wait on Orbit Cloud in its fields', () => {
    const parsed = parseOrbitWrittenNotice(PINNED, fmt, undefined, now)!;
    expect(parsed).toMatchObject({ title: 'Sandbox running', summary: 'orbit-sandbox · until 6:35 PM', badge: 'waited 27 s' });
    expect(parsed.facts).toEqual([
      { label: 'Runs until', value: '6:35 PM, in 7 h 59 min' },
      { label: 'Waited', value: '27 s for room on Orbit Cloud' },
      { label: 'Image', value: 'orbit-sandbox', mono: true, detail: 'sha256:68ecb629…' },
      { label: 'Sandbox', value: '5NGGsKsrfBiukDGWGjLTcY', mono: true, sandboxId: '5NGGsKsrfBiukDGWGjLTcY' },
    ]);
  });

  it('has no tag when it did not wait, and no time left once its stop time has passed', () => {
    const noWait = PINNED.replace(' It waited 27 s for room.', '');
    const parsed = parseOrbitWrittenNotice(noWait, fmt, undefined, Date.parse('2026-12-16T11:00:00.000Z'))!;
    expect(parsed.badge).toBeUndefined();
    expect(parsed.facts?.[0]).toEqual({ label: 'Runs until', value: '6:35 PM' });
  });

  it('reads the digest of the older text, which named it twice', () => {
    const hex = '68ecb629791cf3df178edeb8b9dd4b5254b988b6aacaaeb24f615e850eec8577';
    const older = PINNED.replace(`@sha256:${hex},`, `@sha256:${hex} (sha256:${hex}),`);
    expect(parseOrbitWrittenNotice(older, fmt)?.facts?.find((f) => f.label === 'Image'))
      .toEqual({ label: 'Image', value: 'orbit-sandbox', mono: true, detail: 'sha256:68ecb629…' });
  });

  it('draws the tag and a copy button, and the way to the sandbox only when the session lists it', () => {
    const alone = renderToStaticMarkup(<Transcript events={[event(PINNED, true)]} />);
    expect(alone).toContain('<span class="bgwake-status orbitwake-badge">waited 27 s</span>');
    expect(alone).toContain('aria-label="Copy sandbox ID"');
    expect(alone).not.toContain('Open in Sandboxes');

    const listed = new Map<string, SandboxLiveStatus>([['5NGGsKsrfBiukDGWGjLTcY', { state: 'RUNNING', kind: 'LINUX' }]]);
    const html = renderToStaticMarkup(
      <SessionSandboxesCtx.Provider value={listed}>
        <Transcript events={[event(PINNED, true)]} />
      </SessionSandboxesCtx.Provider>,
    );
    expect(html).toContain('Open in Sandboxes ›');

    const other = new Map<string, SandboxLiveStatus>([['someOtherSandbox', { state: 'RUNNING', kind: 'LINUX' }]]);
    expect(renderToStaticMarkup(
      <SessionSandboxesCtx.Provider value={other}>
        <Transcript events={[event(PINNED, true)]} />
      </SessionSandboxesCtx.Provider>,
    )).not.toContain('Open in Sandboxes');
  });
});
