import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Transcript, type RunEvent } from './Transcript';
import { orbitWrittenName } from './OrbitEventLine';

/**
 * A turn Orbit wrote in words of its own is nobody's message (owner 2026-12-05, after the orphan
 * sweep's notice drew on the reader's side). The server marks its echo `authoredByOrbit` by the turn's
 * key (apiserver orbit-message.ts); a turn no card or line of its own knows is then the From Orbit
 * line, never the reader's bubble. The words below follow the templates their writers use today, as a
 * production census of 2026-12-05 found them drawn as bubbles: a sandbox's lifecycle
 * (managed-runners/sandbox-sweep.ts), a reply's unreachable files (runner-go reply_attachments.go) and
 * the orphan sweep's notice as echoed before its card existed.
 */

const SANDBOX = 'Sandbox a0c354d6-fe4a-4421-a843-d7f60b9054d5 is running, registry/orbit-sandbox@sha256:afc5 '
  + '(sha256:afc5), until 2026-12-05T16:14:09.507Z. Its checkout is in /work.';
const REPLY_FILE = '[Orbit: your last reply linked a file the user cannot open: `../DESIGN.md` does not exist. '
  + 'Only a file inside `/work` is attached: copy it into one of them and link the copy. Do it now, then reply '
  + 'with the corrected links only: do not repeat the rest of your reply.]';
const ORPHAN = '[Nobody has this: a pending item of task “Fix the claim”]\n\n'
  + 'Task “Fix the claim” has a running session. It has reported no progress since 2026-12-04T11:10:54.086Z.\n'
  + 'Nobody can move it now.';

const event = (text: string, authoredByOrbit: boolean): RunEvent => ({
  seq: 7,
  type: 'user',
  turnId: 'turn-1',
  ts: '2026-12-05T15:16:33.486Z',
  payload: { text, ...(authoredByOrbit ? { authoredByOrbit: true } : {}) },
});

describe('a turn Orbit wrote in words of its own', () => {
  it.each([
    ['a sandbox’s lifecycle', SANDBOX, 'Sandbox a0c354d6-fe4a-4421-a843-d7f60b9054d5 is running'],
    ['a reply’s unreachable files', REPLY_FILE, 'your last reply linked a file the user cannot open'],
    ['the orphan sweep’s notice echoed with no card', ORPHAN, 'Nobody has this: a pending item of task “Fix the claim”'],
  ])('draws %s as the From Orbit line, with its words under Details', (_what, text, name) => {
    const html = renderToStaticMarkup(<Transcript events={[event(text, true)]} />);

    expect(html).toContain('From Orbit');
    expect(html).toContain(`<span class="bgwake-name">${name.replace(/&/g, '&amp;')}`);
    expect(html).toContain('What the agent read');
    expect(html).not.toContain('chat-user');
  });

  it('leaves the same words the reader’s bubble when the server does not say Orbit wrote them', () => {
    const html = renderToStaticMarkup(<Transcript events={[event(SANDBOX, false)]} />);

    expect(html).toContain('chat-user');
    expect(html).not.toContain('From Orbit');
  });

  it('keeps a turn the reader attached something to as their bubble', () => {
    const withFile: RunEvent = {
      ...event(SANDBOX, true),
      payload: { text: SANDBOX, authoredByOrbit: true, attachments: [{ id: 'a1', mime: 'image/png' }] },
    };
    expect(renderToStaticMarkup(<Transcript events={[withFile]} />)).toContain('chat-user');
  });

  it('names the line by the first line, less the frame Orbit’s words open with', () => {
    expect(orbitWrittenName(ORPHAN)).toBe('Nobody has this: a pending item of task “Fix the claim”');
    expect(orbitWrittenName('From Orbit · handoff note\n\nThe owner is handing this project over.')).toBe('handoff note');
    expect(orbitWrittenName('[Orbit] The runner update interrupted this turn; continue.')).toBe('The runner update interrupted this turn; continue.');
    expect(orbitWrittenName(SANDBOX)).toBe(SANDBOX);
  });
});
