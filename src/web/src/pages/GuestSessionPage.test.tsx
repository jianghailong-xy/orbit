// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GuestQueuedTurn, TimelineMarker, TurnTranslation } from '@orbit/shared';
import type { GuestSession, GuestSessionNow, SharedEvent } from '../api';

/**
 * The guest view (docs/session-guests-design.md §4; boards docs/mocks/share-links/10-session-guests-3 and
 * 11-guest-one-link-2), mounted whole over the guest door as `/sessions/<id>` draws it in the app's pane: the frame says who shared it, how it stands and that the reader is
 * a Guest; the composer takes words and images (pasted, dropped or picked, uploaded through the guest door) and says
 * where it runs; the session waiting on its owner, having ended, and
 * no longer being shared each read as the board draws them; and what the conversation adds is followed.
 */

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: vi.fn(),
  getGuestSession: vi.fn(),
  getGuestEventPage: vi.fn(),
  getGuestEventsAfter: vi.fn(),
  getGuestEventFull: vi.fn(),
  sendGuestTurn: vi.fn(),
  cancelGuestTurn: vi.fn(),
  steerGuestTurn: vi.fn(),
  optimizeGuestPrompt: vi.fn(),
  optimizePrompt: vi.fn(),
  getGuestTurns: vi.fn(),
  retryGuestTurnTranslation: vi.fn(),
  sendGuestTurnAsWritten: vi.fn(),
  uploadGuestAttachment: vi.fn(),
  fetchAttachmentObjectUrl: vi.fn(),
  fetchGuestAttachmentObjectUrl: vi.fn(),
}));
const {
  api, ApiError, cancelGuestTurn, steerGuestTurn, optimizeGuestPrompt, optimizePrompt, fetchAttachmentObjectUrl,
  fetchGuestAttachmentObjectUrl, getGuestSession, getGuestEventsAfter,
  sendGuestTurn, uploadGuestAttachment, getGuestTurns, retryGuestTurnTranslation, sendGuestTurnAsWritten,
} = await import('../api');
const { GUEST_NOT_SHARED, GuestLinkRedirect, GuestSessionView, guestLimitsLine } = await import('./GuestSessionPage');
const { encodeId } = await import('../lib/idCodec');

const SESSION = '0196f8a2-7c1e-7b3a-9d4e-5f6a7b8c9d0e';
const ts = '2026-11-12T10:02:00.000Z';

const user = (seq: number, text: string, from?: string): SharedEvent => ({
  seq, type: 'user', turnId: `t${seq}`, ts,
  payload: { text, ...(from ? { externalSender: { source: 'ORBIT_GUEST', name: from } } : {}) },
});
const assistant = (seq: number, text: string): SharedEvent => ({
  seq, type: 'assistant', turnId: `t${seq}`, ts, payload: { text },
});
const EVENTS: SharedEvent[] = [
  user(1, 'Can we give pg specs a retry budget instead of skipping link-heartbeat?'),
  assistant(2, 'I’d retry only tests tagged @flaky, at most twice.'),
  user(3, 'Twice is fine, but CI should fail if the same test needed a retry three runs in a row.', 'Alice Chen'),
  user(4, 'And list them in the summary.', 'Ravi Kumar'),
];

type Run = 'RUNNING' | 'AWAITING_INPUT' | 'ENDED';
const head = (run: Run, over: Partial<GuestSession> = {}): GuestSession => ({
  title: 'Retry budget for flaky pg specs',
  workspaceName: null,
  status: run === 'ENDED' ? 'CANCELLED' : run,
  runStatus: run === 'ENDED' ? 'CANCELLED' : run,
  runState: run,
  lifecycleState: 'OPEN',
  createdAt: ts,
  events: EVENTS,
  hasMore: false,
  ownerName: 'Lin Wei',
  waitingOnOwner: false,
  permissionMode: 'auto',
  ...over,
});
const now = (run: Run, events: SharedEvent[], over: Partial<GuestSessionNow> = {}): GuestSessionNow => {
  const { hasMore: _h, kind: _k, task: _t, project: _p, scope: _s, ownerName: _o, ...rest } = head(run);
  return { ...rest, events, after: null, ...over };
};

let container: HTMLDivElement;
let root: Root;

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function visit(): Promise<void> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/sessions/${encodeId(SESSION)}`]}>
          <Routes>
            <Route path="/sessions/:id" element={<GuestSessionView sessionId={encodeId(SESSION)} />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await settle();
}

const page = () => container.textContent ?? '';
const q = <T extends Element = HTMLElement>(sel: string) => container.querySelector<T>(sel);
const limitsLine = () => q('.composer-guest-limits')?.textContent;
const sendErrorText = () => q('.guest-composer-error')?.textContent;
const restartNote = () => q('.guest-composer-note')?.textContent;
const composerBox = () => q<HTMLTextAreaElement>('.composer-box textarea')!;
const sendButton = () => q<HTMLButtonElement>('.composer-box button.composer-send')!;

async function typeIntoComposer(text: string): Promise<void> {
  const box = composerBox();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, text);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function typeAndSend(text: string): Promise<void> {
  await typeIntoComposer(text);
  await act(async () => {
    sendButton().dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await settle();
}

let mePreferences: Record<string, unknown> = {};
let mePromptOptimizerAvailable = true;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  mePreferences = {};
  mePromptOptimizerAvailable = true;
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }));
  vi.mocked(api).mockReset();
  vi.mocked(api).mockImplementation(async (path: string) => {
    if (path === '/users/me') {
      return {
        id: 'u-alice',
        name: 'Alice Chen',
        email: 'alice@example.com',
        preferences: mePreferences,
        promptOptimizerAvailable: mePromptOptimizerAvailable,
      };
    }
    throw new Error(`unexpected ${path}`);
  });
  for (const fn of [
    getGuestSession, getGuestEventsAfter, sendGuestTurn, cancelGuestTurn, steerGuestTurn,
    optimizeGuestPrompt, optimizePrompt, uploadGuestAttachment, getGuestTurns,
    retryGuestTurnTranslation, sendGuestTurnAsWritten,
  ]) {
    vi.mocked(fn).mockReset();
  }
  vi.mocked(getGuestEventsAfter).mockImplementation(async () => now('RUNNING', []));
  vi.mocked(getGuestTurns).mockResolvedValue([]);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
});

describe('the guest page', { timeout: 30_000 }, () => {
  it('running: Shared by, the status and Guest, the transcript, and a composer of words and images', async () => {
    vi.mocked(getGuestSession).mockResolvedValue(head('RUNNING'));
    await visit();
    expect(vi.mocked(getGuestSession)).toHaveBeenCalledWith(encodeId(SESSION), 200);
    expect(q('.share-crumb.is-here')?.textContent).toBe('Retry budget for flaky pg specs');
    expect(q('.share-subtitle')?.textContent).toBe('Shared by Lin Wei');
    expect(q('.share-right .status-pill')?.textContent).toBe('Running');
    expect(q('.share-badge')?.textContent).toBe('Guest');
    expect(page()).not.toContain('Read-only');
    // The transcript: the owner's words unheaded, the reader's own headed You, another guest's From <name>.
    const heads = [...container.querySelectorAll('.chat-user-from')].map((el) => el.textContent);
    expect(heads).toEqual(['You', 'From Ravi Kumar']);
    expect(page()).toContain('Can we give pg specs a retry budget');
    expect(page()).toContain('at most twice');
    // SessionComposer in guest role: text, image picker, limits line, ✦ Optimize, Send — no owner limit controls.
    const box = q('.composer-box')!;
    expect(box).not.toBeNull();
    expect(q('form.guest-composer')).toBeNull();
    expect(composerBox().placeholder).toBe('Message Lin Wei’s agent…');
    expect([...box.querySelectorAll('.composer-toolbar button')].map((b) => b.getAttribute('aria-label'))).toEqual([
      'Attach image',
      'Optimize this draft',
      'Add to current work',
    ]);
    const inputs = [...box.querySelectorAll('input')];
    expect(inputs.map((i) => [i.type, i.accept])).toEqual([['file', 'image/png,image/jpeg,image/webp,image/gif']]);
    expect(limitsLine()).toBe('Lin Wei’s agent · Auto · Lin Wei approves risky steps');
    expect(q('.guest-waiting')).toBeNull();
  });

  it('draws a turn’s image through the guest door, never the owner’s /attachments/:id', async () => {
    vi.mocked(fetchAttachmentObjectUrl).mockReset();
    vi.mocked(fetchGuestAttachmentObjectUrl).mockReset();
    vi.mocked(fetchGuestAttachmentObjectUrl).mockResolvedValue('blob:guest-image');
    const shot: SharedEvent = {
      seq: 5, type: 'user', turnId: 't5', ts,
      payload: { text: 'This does not list the sessions', attachments: [{ id: 'att-1', mime: 'image/png', name: 'shot.png' }] },
    };
    vi.mocked(getGuestSession).mockResolvedValue(head('RUNNING', { events: [...EVENTS, shot] }));
    await visit();
    expect(vi.mocked(fetchGuestAttachmentObjectUrl)).toHaveBeenCalledWith(encodeId(SESSION), 'att-1');
    expect(vi.mocked(fetchAttachmentObjectUrl)).not.toHaveBeenCalled();
    expect(q<HTMLImageElement>('img[src="blob:guest-image"]')).not.toBeNull();
  });

  it('sends text as it is — a leading ! is no shell — and follows the echo and the reply', async () => {
    vi.mocked(getGuestSession).mockResolvedValue(head('RUNNING'));
    vi.mocked(sendGuestTurn).mockResolvedValue({ turnId: 't9', revived: false });
    await visit();
    const echo = { ...user(5, '!ls -la', 'Alice Chen'), turnId: 't9' };
    const reply = assistant(6, 'That reads as a message, not a command.');
    vi.mocked(getGuestEventsAfter).mockImplementation(async (_id, { after }) =>
      now('RUNNING', [echo, reply].filter((e) => e.seq > after)),
    );
    await typeAndSend('!ls -la');
    expect(vi.mocked(sendGuestTurn)).toHaveBeenCalledTimes(1);
    const [id, body] = vi.mocked(sendGuestTurn).mock.calls[0]!;
    expect(id).toBe(encodeId(SESSION));
    expect(Object.keys(body).sort()).toEqual(['clientTurnId', 'content']);
    expect(body.content).toBe('!ls -la');
    // Asked at once after the send, from the newest event the page holds.
    expect(vi.mocked(getGuestEventsAfter)).toHaveBeenCalledWith(encodeId(SESSION), { after: 4, limit: 200 });
    expect(page()).toContain('That reads as a message, not a command.');
    expect([...container.querySelectorAll('.chat-user-from')].map((el) => el.textContent)).toEqual(['You', 'From Ravi Kumar', 'You']);
    expect(composerBox().value).toBe('');
  });

  it('an image picked, previewed and removable, goes out through the guest door with the words', async () => {
    vi.mocked(getGuestSession).mockResolvedValue(head('RUNNING'));
    vi.mocked(sendGuestTurn).mockResolvedValue({ turnId: 't9', revived: false });
    vi.mocked(uploadGuestAttachment).mockImplementation(async (_id, file) => ({ id: `id-${file.name}` }));
    URL.createObjectURL = vi.fn((f: Blob) => `blob:${(f as File).name}`);
    URL.revokeObjectURL = vi.fn();
    await visit();
    const pick = async (...files: File[]) => {
      const input = q<HTMLInputElement>('input[type="file"]')!;
      Object.defineProperty(input, 'files', { value: files, configurable: true });
      await act(async () => {
        input.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await settle();
    };
    await pick(new File([new Uint8Array([1])], 'one.png', { type: 'image/png' }), new File([new Uint8Array([2])], 'two.jpg', { type: 'image/jpeg' }));
    expect(vi.mocked(uploadGuestAttachment).mock.calls.map(([id, f]) => [id, f.name])).toEqual([
      [encodeId(SESSION), 'one.png'], [encodeId(SESSION), 'two.jpg'],
    ]);
    expect([...container.querySelectorAll('.composer-attach img')].map((img) => img.getAttribute('src'))).toEqual(['blob:one.png', 'blob:two.jpg']);
    // Removed before sending: it does not go.
    await act(async () => {
      container.querySelectorAll<HTMLButtonElement>('.composer-attach-remove')[1]!.click();
    });
    expect(container.querySelectorAll('.composer-attach')).toHaveLength(1);
    await typeAndSend('This is what I see');
    const [, body] = vi.mocked(sendGuestTurn).mock.calls[0]!;
    expect(Object.keys(body).sort()).toEqual(['attachmentIds', 'clientTurnId', 'content']);
    expect(body).toMatchObject({ content: 'This is what I see', attachmentIds: ['id-one.png'] });
    expect(container.querySelectorAll('.composer-attach')).toHaveLength(0);
  });

  it('an image pasted or dropped is staged; an image alone may be sent; a file that is no image is not taken', async () => {
    vi.mocked(getGuestSession).mockResolvedValue(head('RUNNING'));
    vi.mocked(sendGuestTurn).mockResolvedValue({ turnId: 't9', revived: false });
    vi.mocked(uploadGuestAttachment).mockImplementation(async (_id, file) => ({ id: `id-${file.name}` }));
    URL.createObjectURL = vi.fn((f: Blob) => `blob:${(f as File).name}`);
    URL.revokeObjectURL = vi.fn();
    await visit();
    const send = sendButton();
    expect(send.disabled).toBe(true);
    const pasted = new File([new Uint8Array([1])], 'pasted.png', { type: 'image/png' });
    const paste = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(paste, 'clipboardData', { value: { items: [{ kind: 'file', getAsFile: () => pasted }] } });
    await act(async () => {
      composerBox().dispatchEvent(paste);
    });
    await settle();
    const drop = new Event('drop', { bubbles: true, cancelable: true });
    const dropped = new File([new Uint8Array([2])], 'dropped.webp', { type: 'image/webp' });
    const notImage = new File([new Uint8Array([3])], 'notes.pdf', { type: 'application/pdf' });
    Object.defineProperty(drop, 'dataTransfer', { value: { files: [dropped, notImage], types: ['Files'] } });
    await act(async () => {
      q('.composer-box')!.dispatchEvent(drop);
    });
    await settle();
    expect(vi.mocked(uploadGuestAttachment).mock.calls.map(([, f]) => f.name)).toEqual(['pasted.png', 'dropped.webp']);
    expect(send.disabled).toBe(false);
    await act(async () => {
      send.click();
    });
    await settle();
    expect(vi.mocked(sendGuestTurn).mock.calls[0]![1]).toMatchObject({ content: '', attachmentIds: ['id-pasted.png', 'id-dropped.webp'] });
  });

  it('a Send pressed while an image is still uploading is held, then goes out with it once the upload lands', async () => {
    vi.mocked(getGuestSession).mockResolvedValue(head('RUNNING'));
    vi.mocked(sendGuestTurn).mockResolvedValue({ turnId: 't9', revived: false });
    let finish: ((value: { id: string }) => void) | null = null;
    vi.mocked(uploadGuestAttachment).mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    URL.createObjectURL = vi.fn((f: Blob) => `blob:${(f as File).name}`);
    URL.revokeObjectURL = vi.fn();
    await visit();
    const shot = new File([new Uint8Array([1])], 'shot.png', { type: 'image/png' });
    const paste = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(paste, 'clipboardData', { value: { items: [{ kind: 'file', getAsFile: () => shot }] } });
    await act(async () => {
      composerBox().dispatchEvent(paste);
    });
    await settle();
    // Still uploading: Send is offered rather than greyed out.
    expect(sendButton().disabled).toBe(false);
    await typeIntoComposer('Look at this');
    await act(async () => {
      sendButton().click();
    });
    await settle();
    // Held, not dropped: nothing went out, the words and the chip stay, and the button is busy.
    expect(vi.mocked(sendGuestTurn)).not.toHaveBeenCalled();
    expect(composerBox().value).toBe('Look at this');
    expect(container.querySelectorAll('.composer-attach')).toHaveLength(1);
    expect(sendButton().disabled).toBe(true);
    await act(async () => finish!({ id: 'id-shot' }));
    await settle();
    expect(vi.mocked(sendGuestTurn)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sendGuestTurn).mock.calls[0]![1]).toMatchObject({ content: 'Look at this', attachmentIds: ['id-shot'] });
  });

  it('draws the message the moment Send is pressed, before the door answers', async () => {
    vi.mocked(getGuestSession).mockResolvedValue(head('RUNNING'));
    let accept!: (answer: { turnId: string; revived: boolean }) => void;
    vi.mocked(sendGuestTurn).mockReturnValue(new Promise((resolve) => { accept = resolve; }));
    await visit();
    await typeAndSend('Ship it on Friday');
    expect(page()).toContain('Ship it on Friday');
    expect([...container.querySelectorAll('.chat-user-from')].map((el) => el.textContent)).toEqual(['You', 'From Ravi Kumar', 'You']);
    expect(composerBox().value).toBe('');
    // The runner's echo replaces it: one bubble, not two.
    vi.mocked(getGuestEventsAfter).mockImplementation(async (_id, { after }) =>
      now('RUNNING', [{ ...user(5, 'Ship it on Friday', 'Alice Chen'), turnId: 't9' }].filter((e) => e.seq > after)),
    );
    accept({ turnId: 't9', revived: false });
    await settle();
    expect(page().split('Ship it on Friday').length - 1).toBe(1);
    expect([...container.querySelectorAll('.chat-user-from')].map((el) => el.textContent)).toEqual(['You', 'From Ravi Kumar', 'You']);
  });

  it('draws a pasted image in the sent bubble at once, and keeps it there when the echo lands', async () => {
    vi.mocked(getGuestSession).mockResolvedValue(head('RUNNING'));
    vi.mocked(uploadGuestAttachment).mockImplementation(async (_id, file) => ({ id: `id-${file.name}` }));
    vi.mocked(fetchGuestAttachmentObjectUrl).mockReset();
    vi.mocked(fetchGuestAttachmentObjectUrl).mockReturnValue(new Promise(() => {}));
    URL.createObjectURL = vi.fn((f: Blob) => `blob:${(f as File).name}`);
    URL.revokeObjectURL = vi.fn();
    let accept!: (answer: { turnId: string; revived: boolean }) => void;
    vi.mocked(sendGuestTurn).mockReturnValue(new Promise((resolve) => { accept = resolve; }));
    await visit();
    const pasted = new File([new Uint8Array([1])], 'pasted.png', { type: 'image/png' });
    const paste = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(paste, 'clipboardData', { value: { items: [{ kind: 'file', getAsFile: () => pasted }] } });
    await act(async () => {
      composerBox().dispatchEvent(paste);
    });
    await settle();
    const sentImages = () => [...container.querySelectorAll('.chat-images img')].map((img) => img.getAttribute('src'));
    await typeAndSend('Wrong picture, add ALL here');
    // Before the door answers: the bubble has the picture, from the local preview.
    expect(sentImages()).toEqual(['blob:pasted.png']);
    vi.mocked(getGuestEventsAfter).mockImplementation(async (_id, { after }) =>
      now('RUNNING', [{
        ...user(5, 'Wrong picture, add ALL here', 'Alice Chen'),
        turnId: 't9',
        payload: { text: 'Wrong picture, add ALL here', attachments: [{ id: 'id-pasted.png', mime: 'image/png' }], externalSender: { source: 'ORBIT_GUEST', name: 'Alice Chen' } },
      }].filter((e) => e.seq > after)),
    );
    accept({ turnId: 't9', revived: false });
    await settle();
    // The echo is drawn with the same preview, not fetched back blank; and the preview is not freed under it.
    expect(page().split('Wrong picture, add ALL here').length - 1).toBe(1);
    expect(sentImages()).toEqual(['blob:pasted.png']);
    expect(URL.revokeObjectURL).not.toHaveBeenCalledWith('blob:pasted.png');
  });

  it('asks again within half a second while its echo is not there yet, not four seconds later', async () => {
    vi.mocked(getGuestSession).mockResolvedValue(head('RUNNING'));
    vi.mocked(sendGuestTurn).mockResolvedValue({ turnId: 't9', revived: false });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await act(async () => {
        void visit();
        await vi.advanceTimersByTimeAsync(10);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10);
      });
      expect(q('.composer-box textarea')).not.toBeNull();
      // The read right after the send comes back before the runner has written the message (production 11-16).
      vi.mocked(getGuestEventsAfter).mockImplementation(async () => now('RUNNING', []));
      const box = composerBox();
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, 'Ship it on Friday');
        box.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => {
        sendButton().dispatchEvent(new MouseEvent('click', { bubbles: true }));
        await vi.advanceTimersByTimeAsync(10);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10);
      });
      expect(vi.mocked(getGuestEventsAfter)).toHaveBeenCalledTimes(1);
      vi.mocked(getGuestEventsAfter).mockImplementation(async () =>
        now('RUNNING', [{ ...user(5, 'Ship it on Friday', 'Alice Chen'), turnId: 't9' }]),
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      expect(vi.mocked(getGuestEventsAfter)).toHaveBeenCalledTimes(2);
      expect(page().split('Ship it on Friday').length - 1).toBe(1);
      // Echoed: back on the working clock.
      vi.mocked(getGuestEventsAfter).mockImplementation(async () => now('RUNNING', []));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3_000);
      });
      expect(vi.mocked(getGuestEventsAfter)).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a message queued behind the running turn says so under it, and Cancel takes it back to the composer', async () => {
    vi.mocked(getGuestSession).mockResolvedValue(head('RUNNING'));
    vi.mocked(sendGuestTurn).mockResolvedValue({ turnId: 't9', revived: false, placement: 'queued' });
    vi.mocked(cancelGuestTurn).mockResolvedValue({ ok: true });
    await visit();
    await typeAndSend('Is it deployed yet?');
    expect(q('.chat-queued-tag')?.textContent).toBe('Queued for next turn');
    const cancel = [...container.querySelectorAll('.chat-queued-meta a')].find((a) => a.textContent === 'Cancel')!;
    await act(async () => {
      cancel.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await settle();
    expect(vi.mocked(cancelGuestTurn)).toHaveBeenCalledWith(encodeId(SESSION), 't9');
    expect(page()).not.toContain('Queued for next turn');
    expect([...container.querySelectorAll('.chat-user-from')].map((el) => el.textContent)).toEqual(['You', 'From Ravi Kumar']);
    expect(composerBox().value).toBe('Is it deployed yet?');
  });

  it('the queued line leaves once the runner echoes the message', async () => {
    vi.mocked(getGuestSession).mockResolvedValue(head('RUNNING'));
    vi.mocked(sendGuestTurn).mockResolvedValue({ turnId: 't9', revived: false, placement: 'queued' });
    vi.mocked(getGuestEventsAfter).mockImplementation(async () => now('RUNNING', []));
    await visit();
    await typeAndSend('Is it deployed yet?');
    expect(q('.chat-queued-tag')?.textContent).toBe('Queued for next turn');
    vi.mocked(getGuestEventsAfter).mockImplementation(async (_id, { after }) =>
      now('RUNNING', [{ ...user(5, 'Is it deployed yet?', 'Alice Chen'), turnId: 't9' }].filter((e) => e.seq > after)),
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 700));
    });
    await settle();
    expect(q('.chat-queued-tag')).toBeNull();
    expect(page().split('Is it deployed yet?').length - 1).toBe(1);
  });

  it('a send the door refuses takes its bubble away and puts the words back in the composer', async () => {
    vi.mocked(getGuestSession).mockResolvedValue(head('RUNNING'));
    vi.mocked(sendGuestTurn).mockRejectedValue(new ApiError('The runner is offline.', 409));
    await visit();
    await typeAndSend('Ship it on Friday');
    expect(composerBox().value).toBe('Ship it on Friday');
    expect([...container.querySelectorAll('.chat-user-from')].map((el) => el.textContent)).toEqual(['You', 'From Ravi Kumar']);
    expect(sendErrorText()).toBe('The runner is offline.');
  });

  it('a sent image leaves the composer at the press, so it cannot be removed from under its bubble, and comes back if the send fails', async () => {
    vi.mocked(getGuestSession).mockResolvedValue(head('RUNNING'));
    vi.mocked(uploadGuestAttachment).mockImplementation(async (_id, file) => ({ id: `id-${file.name}` }));
    URL.createObjectURL = vi.fn((f: Blob) => `blob:${(f as File).name}`);
    URL.revokeObjectURL = vi.fn();
    let refuse!: (e: Error) => void;
    vi.mocked(sendGuestTurn).mockReturnValue(new Promise((_resolve, reject) => { refuse = reject; }));
    await visit();
    const input = q<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, 'files', { value: [new File([new Uint8Array([1])], 'shot.png', { type: 'image/png' })], configurable: true });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await settle();
    await typeAndSend('See this');
    // On its way: in the bubble, not in the composer.
    expect(container.querySelectorAll('.composer-attach')).toHaveLength(0);
    expect([...container.querySelectorAll('.chat-images img')].map((img) => img.getAttribute('src'))).toEqual(['blob:shot.png']);
    refuse(new ApiError('The runner is offline.', 409));
    await settle();
    // Refused: the chip is back with its preview intact, and the bubble is gone.
    expect([...container.querySelectorAll('.composer-attach img')].map((img) => img.getAttribute('src'))).toEqual(['blob:shot.png']);
    expect(container.querySelectorAll('.chat-images img')).toHaveLength(0);
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
  });

  it('follows a running session on the public page’s clock: asked again after four seconds, the new reply below', async () => {
    vi.mocked(getGuestSession).mockResolvedValue(head('RUNNING'));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await act(async () => {
        void visit();
        await vi.advanceTimersByTimeAsync(10);
      });
      expect(vi.mocked(getGuestEventsAfter)).not.toHaveBeenCalled();
      vi.mocked(getGuestEventsAfter).mockImplementation(async () => now('RUNNING', [assistant(5, 'Retries are capped at two.')]));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4_000);
      });
      expect(vi.mocked(getGuestEventsAfter)).toHaveBeenCalledWith(encodeId(SESSION), { after: 4, limit: 200 });
      expect(page()).toContain('Retries are capped at two.');
    } finally {
      vi.useRealTimers();
    }
  });

  it('waiting on the owner: Waiting for <owner> to approve, and the composer still takes a message', async () => {
    vi.mocked(getGuestSession).mockResolvedValue(head('AWAITING_INPUT', { waitingOnOwner: true }));
    await visit();
    expect(q('.guest-waiting')?.textContent).toBe('Waiting for Lin Wei to approve');
    expect(limitsLine()).toBe('Lin Wei’s agent · Auto · Lin Wei approves risky steps');
    expect(composerBox().disabled).toBe(false);
  });

  it('idle and waiting for its next message is not waiting on an approval', async () => {
    vi.mocked(getGuestSession).mockResolvedValue(head('AWAITING_INPUT'));
    await visit();
    expect(q('.guest-waiting')).toBeNull();
    expect(limitsLine()).toBe('Lin Wei’s agent · Auto · Lin Wei approves risky steps');
  });

  it('ended: sending restarts the session on the owner’s machine', async () => {
    vi.mocked(getGuestSession).mockResolvedValue(head('ENDED'));
    vi.mocked(sendGuestTurn).mockResolvedValue({ turnId: 't9', revived: true });
    await visit();
    expect(restartNote()).toBe('Send to continue — this restarts the session on Lin Wei’s machine.');
    expect(limitsLine()).toBe('Lin Wei’s agent · Auto · Lin Wei approves risky steps');
    expect(q('.guest-waiting')).toBeNull();
    // Over: nothing is followed until the guest sends.
    expect(vi.mocked(getGuestEventsAfter)).not.toHaveBeenCalled();
    vi.mocked(getGuestEventsAfter).mockImplementation(async () => now('RUNNING', [user(5, 'One more: log the retry count', 'Alice Chen')]));
    await typeAndSend('One more: log the retry count');
    expect(vi.mocked(getGuestEventsAfter)).toHaveBeenCalled();
    expect(q('.share-right .status-pill')?.textContent).toBe('Running');
    expect(restartNote()).toBeUndefined();
  });

  it('removed, left, Trash or deleted: the one page that says it is no longer shared', async () => {
    vi.mocked(getGuestSession).mockRejectedValue(new ApiError('This conversation is no longer shared with you.', 404));
    await visit();
    expect(q('.share-state-title')?.textContent).toBe('This conversation is no longer shared with you.');
    expect(page()).toContain('Ask the person who shared it if you need it again.');
    expect(q('.composer-box')).toBeNull();
  });

  it('removed while open: the next read turns the page into the same answer', async () => {
    vi.mocked(getGuestSession).mockResolvedValue(head('RUNNING'));
    vi.mocked(sendGuestTurn).mockResolvedValue({ turnId: 't9', revived: false });
    await visit();
    vi.mocked(getGuestEventsAfter).mockRejectedValue(new ApiError('This conversation is no longer shared with you.', 404));
    await typeAndSend('still there?');
    expect(q('.share-state-title')?.textContent).toBe('This conversation is no longer shared with you.');
  });
});

/**
 * The guest stream (docs/session-viewer-stream-design.md §3–§4, §7): with an EventSource, the page follows over
 * `/guest-sessions/:id/stream` rather than asking every few seconds. jsdom has none, so every test above reads the
 * polling follow the page falls back to; here a fake stands in for the browser's.
 */
class FakeEventSource {
  static all: FakeEventSource[] = [];
  onopen: ((e: Event) => void) | null = null;
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: ((e: Event) => void) | null = null;
  closed = false;
  constructor(readonly url: string) {
    FakeEventSource.all.push(this);
  }
  close() {
    this.closed = true;
  }
  open() {
    act(() => this.onopen?.(new Event('open')));
  }
  frame(data: unknown) {
    act(() => this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(data) })));
  }
  /** What the browser does when the connection drops, or when the answer is no stream at all (a 404, a 429):
   *  EventSource is told nothing but `error`. */
  fail(_status?: number) {
    act(() => this.onerror?.(new Event('error')));
  }
}
const streams = () => FakeEventSource.all;
const lastStream = () => FakeEventSource.all.at(-1)!;
const sinceOf = (es: FakeEventSource) => new URL(es.url, 'http://x').searchParams.get('sinceSeq');
const pill = () => q('.share-right .status-pill')?.textContent;

function setHidden(hidden: boolean): void {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

/** `visit` under fake timers: its settling waits on setTimeout, so the clock is moved for it. */
async function visitWithFakeClock(): Promise<void> {
  await act(async () => {
    void visit();
    await vi.advanceTimersByTimeAsync(10);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10);
  });
}
const tick = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

describe('the guest page over the guest stream', { timeout: 30_000 }, () => {
  beforeEach(() => {
    FakeEventSource.all = [];
    vi.stubGlobal('EventSource', FakeEventSource);
  });
  afterEach(() => {
    vi.stubGlobal('EventSource', undefined);
    delete (document as { hidden?: boolean }).hidden;
    delete (document as { visibilityState?: string }).visibilityState;
  });

  it('opens the guest stream from the newest event on the page, signed in by access_token, and asks nothing', async () => {
    localStorage.setItem('orbit_token', 'tok-1');
    vi.mocked(getGuestSession).mockResolvedValue(head('RUNNING'));
    await visit();
    expect(streams()).toHaveLength(1);
    const url = new URL(lastStream().url, 'http://x');
    expect(url.pathname).toBe(`/api/guest-sessions/${encodeId(SESSION)}/stream`);
    expect(url.searchParams.has('access_token')).toBe(true);
    expect(sinceOf(lastStream())).toBe('4');
    lastStream().open();
    await settle();
    expect(vi.mocked(getGuestEventsAfter)).not.toHaveBeenCalled();
  });

  it('the sent message is drawn at once and replaced once by the echo the stream brings, with no echo polling', async () => {
    vi.mocked(getGuestSession).mockResolvedValue(head('RUNNING'));
    vi.mocked(sendGuestTurn).mockResolvedValue({ turnId: 't9', revived: false });
    await visit();
    const es = lastStream();
    es.open();
    await typeAndSend('Ship it on Friday');
    expect(page().split('Ship it on Friday').length - 1).toBe(1);
    expect([...container.querySelectorAll('.chat-user-from')].map((el) => el.textContent)).toEqual(['You', 'From Ravi Kumar', 'You']);
    es.frame({ ...user(5, 'Ship it on Friday', 'Alice Chen'), turnId: 't9' });
    await settle();
    expect(page().split('Ship it on Friday').length - 1).toBe(1);
    expect([...container.querySelectorAll('.chat-user-from')].map((el) => el.textContent)).toEqual(['You', 'From Ravi Kumar', 'You']);
    // The echo came on the stream: nothing was asked for it, then or half a second on.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 600));
    });
    expect(vi.mocked(getGuestEventsAfter)).not.toHaveBeenCalled();
    expect(streams()).toHaveLength(1);
  });

  it('the reply appears as it is typed, and the finished message takes the draft’s place', async () => {
    vi.mocked(getGuestSession).mockResolvedValue(head('RUNNING'));
    await visit();
    const es = lastStream();
    es.open();
    es.frame({ seq: 0, type: 'text_delta', payload: { text: 'Retry only ' } });
    await settle();
    expect(page()).toContain('Retry only');
    es.frame({ seq: 0, type: 'text_delta', payload: { text: 'the flaky ones.' } });
    // The draft is redrawn at most every 90 ms (StreamingMessage).
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 120));
    });
    expect(page()).toContain('Retry only the flaky ones.');
    es.frame(assistant(5, 'Retry only the flaky ones.'));
    await settle();
    expect(page().split('Retry only the flaky ones.').length - 1).toBe(1);
  });

  it('head frames drive the status pill and the Waiting for <owner> to approve line', async () => {
    vi.mocked(getGuestSession).mockResolvedValue(head('RUNNING'));
    await visit();
    const es = lastStream();
    es.open();
    expect(pill()).toBe('Running');
    expect(q('.guest-waiting')).toBeNull();
    const { events: _e, after: _a, ...running } = now('RUNNING', []);
    es.frame({ seq: 0, type: 'head', payload: { ...running, waitingOnOwner: true } });
    await settle();
    expect(q('.guest-waiting')?.textContent).toBe('Waiting for Lin Wei to approve');
    expect(limitsLine()).toBe('Lin Wei’s agent · Auto · Lin Wei approves risky steps');
    const { events: _e2, after: _a2, ...ended } = now('ENDED', []);
    es.frame({ seq: 0, type: 'head', payload: { ...ended, waitingOnOwner: false } });
    await settle();
    expect(q('.guest-waiting')).toBeNull();
    expect(pill()).not.toBe('Running');
    expect(restartNote()).toBe('Send to continue — this restarts the session on Lin Wei’s machine.');
    expect(vi.mocked(getGuestEventsAfter)).not.toHaveBeenCalled();
  });

  it('a dropped stream is opened again from the newest seq read, after a backoff', async () => {
    vi.mocked(getGuestSession).mockResolvedValue(head('RUNNING'));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await visitWithFakeClock();
      const first = lastStream();
      first.open();
      first.frame(assistant(5, 'First half.'));
      first.fail();
      expect(first.closed).toBe(true);
      await tick(900);
      expect(streams()).toHaveLength(1);
      await tick(400);
      expect(streams()).toHaveLength(2);
      expect(sinceOf(lastStream())).toBe('5');
      // That reopen fails too: the next waits twice as long.
      lastStream().fail();
      await tick(1_900);
      expect(streams()).toHaveLength(2);
      await tick(400);
      expect(streams()).toHaveLength(3);
      lastStream().open();
      lastStream().frame(assistant(6, 'Second half.'));
      expect(page()).toContain('First half.');
      expect(page()).toContain('Second half.');
      expect(vi.mocked(getGuestEventsAfter)).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a hidden tab closes the stream, and returning opens it again from where it was', async () => {
    vi.mocked(getGuestSession).mockResolvedValue(head('RUNNING'));
    await visit();
    const first = lastStream();
    first.open();
    first.frame(assistant(5, 'Before you looked away.'));
    setHidden(true);
    expect(first.closed).toBe(true);
    await settle();
    expect(streams()).toHaveLength(1);
    expect(vi.mocked(getGuestEventsAfter)).not.toHaveBeenCalled();
    setHidden(false);
    await settle();
    expect(streams()).toHaveLength(2);
    expect(sinceOf(lastStream())).toBe('5');
  });

  it('gone: the stream ends and the page says it is no longer shared', async () => {
    vi.mocked(getGuestSession).mockResolvedValue(head('RUNNING'));
    await visit();
    const es = lastStream();
    es.open();
    es.frame({ type: 'gone' });
    await settle();
    expect(es.closed).toBe(true);
    expect(q('.share-state-title')?.textContent).toBe(GUEST_NOT_SHARED);
    expect(q('.composer-box')).toBeNull();
  });

  it('a stream refused with 429 falls back to polling on the working clock', async () => {
    vi.mocked(getGuestSession).mockResolvedValue(head('RUNNING'));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await visitWithFakeClock();
      lastStream().fail(429);
      vi.mocked(getGuestEventsAfter).mockImplementation(async (_id, { after }) =>
        now('RUNNING', [assistant(5, 'Polled in.')].filter((e) => e.seq > after)),
      );
      await tick(3_900);
      expect(vi.mocked(getGuestEventsAfter)).not.toHaveBeenCalled();
      await tick(200);
      expect(vi.mocked(getGuestEventsAfter)).toHaveBeenCalledWith(encodeId(SESSION), { after: 4, limit: 200 });
      expect(page()).toContain('Polled in.');
      // Polling now: no stream is opened again.
      await tick(60_000);
      expect(streams()).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a server without the stream (404) falls back to polling, the half-second echo polling included', async () => {
    vi.mocked(getGuestSession).mockResolvedValue(head('RUNNING'));
    vi.mocked(sendGuestTurn).mockResolvedValue({ turnId: 't9', revived: false });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await visitWithFakeClock();
      lastStream().fail(404);
      await tick(10);
      vi.mocked(getGuestEventsAfter).mockImplementation(async () => now('RUNNING', []));
      const box = composerBox();
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, 'Ship it on Friday');
        box.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => {
        sendButton().dispatchEvent(new MouseEvent('click', { bubbles: true }));
        await vi.advanceTimersByTimeAsync(10);
      });
      await tick(10);
      expect(page()).toContain('Ship it on Friday');
      expect(vi.mocked(getGuestEventsAfter)).toHaveBeenCalledTimes(1);
      vi.mocked(getGuestEventsAfter).mockImplementation(async () =>
        now('RUNNING', [{ ...user(5, 'Ship it on Friday', 'Alice Chen'), turnId: 't9' }]),
      );
      await tick(500);
      expect(vi.mocked(getGuestEventsAfter)).toHaveBeenCalledTimes(2);
      expect(page().split('Ship it on Friday').length - 1).toBe(1);
      expect(streams()).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the guest’s held message (board docs/mocks/guest-held-message, web frames 3–4)', { timeout: 30_000 }, () => {
  // What the guest typed, in a language the agent does not work in: the board's own example, kept as escapes.
  const WORDS = '\u597d\u7684\uff0c\u8bf7\u76f4\u63a5\u4fee\u590d';
  const row = (translation?: Partial<TurnTranslation>, over: Partial<GuestQueuedTurn> = {}): GuestQueuedTurn => ({
    turnId: 't9', kind: 'message', content: WORDS, attachments: [], createdAt: ts,
    ...(translation ? { translation: { state: 'TRANSLATING', from: 'zh-Hans', original: WORDS, ...translation } } : {}),
    ...over,
  });
  const translating = row({});
  const failed = row({ state: 'FAILED' });
  const foot = () => q('.chat-translate-foot')?.textContent;
  const press = async (label: string) => {
    const button = [...container.querySelectorAll('button.chat-translate-action')].find((b) => b.textContent === label)!;
    await act(async () => {
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await settle();
  };
  /** The page on the stream, its list read after the first head. */
  async function visitHeld(rows: GuestQueuedTurn[]): Promise<FakeEventSource> {
    vi.mocked(getGuestSession).mockResolvedValue(head('AWAITING_INPUT'));
    vi.mocked(getGuestTurns).mockResolvedValue(rows);
    await visit();
    const es = lastStream();
    es.open();
    es.frame({ seq: 0, type: 'head', payload: {} });
    await settle();
    return es;
  }
  async function changed(es: FakeEventSource, rows: GuestQueuedTurn[]): Promise<void> {
    vi.mocked(getGuestTurns).mockResolvedValue(rows);
    es.frame({ seq: 0, type: 'guest_turns_changed', payload: {} });
    await settle();
  }

  beforeEach(() => {
    FakeEventSource.all = [];
    vi.stubGlobal('EventSource', FakeEventSource);
  });
  afterEach(() => {
    vi.stubGlobal('EventSource', undefined);
  });

  it('translating: the guest’s words with the Translating… chip, no queue line and nothing to press', async () => {
    await visitHeld([translating]);
    expect(vi.mocked(getGuestTurns)).toHaveBeenCalledWith(encodeId(SESSION));
    expect(page()).toContain(WORDS);
    expect(q('.chat-translate-chip')?.textContent).toBe('Translating…');
    expect(q('.chat-queued-meta')).toBeNull();
    expect(container.querySelector('button.chat-translate-action')).toBeNull();
  });

  it('a change frame reads the list again: translating becomes the failure line, saying why when known', async () => {
    const es = await visitHeld([translating]);
    await changed(es, [failed]);
    expect(foot()).toBe('Couldn\'t translate, so it wasn\'t sent·Retry·Send as written·Cancel');
    await changed(es, [row({ state: 'FAILED', failureReason: 'TIMEOUT' })]);
    expect(foot()).toContain('The translator didn\'t answer in time, so it wasn\'t sent');
    expect(composerBox().disabled).toBe(false);
  });

  it('Retry posts to the guest door and the message is translating again', async () => {
    await visitHeld([failed]);
    vi.mocked(retryGuestTurnTranslation).mockImplementation(async () => {
      vi.mocked(getGuestTurns).mockResolvedValue([translating]);
      return { turnId: 't9', translation: translating.translation! };
    });
    await press('Retry');
    expect(vi.mocked(retryGuestTurnTranslation)).toHaveBeenCalledWith(encodeId(SESSION), 't9');
    expect(q('.chat-translate-chip')?.textContent).toBe('Translating…');
  });

  it('Send as written posts to the guest door, and the message waits its turn as typed until its echo', async () => {
    const es = await visitHeld([failed]);
    const asWritten = row({ state: 'SENT_AS_WRITTEN' });
    vi.mocked(sendGuestTurnAsWritten).mockImplementation(async () => {
      vi.mocked(getGuestTurns).mockResolvedValue([asWritten]);
      return { turnId: 't9', translation: asWritten.translation! };
    });
    await press('Send as written');
    expect(vi.mocked(sendGuestTurnAsWritten)).toHaveBeenCalledWith(encodeId(SESSION), 't9');
    expect(q('.chat-translate-foot')).toBeNull();
    expect(q('.chat-queued-tag')?.textContent).toBe('Queued for next turn');
    es.frame({ ...user(5, WORDS, 'Alice Chen'), turnId: 't9' });
    await settle();
    expect(q('.chat-queued-tag')).toBeNull();
    expect(page().split(WORDS).length - 1).toBe(1);
  });

  it('a refused Retry says why above the composer and reads the list again', async () => {
    await visitHeld([failed]);
    vi.mocked(retryGuestTurnTranslation).mockImplementation(async () => {
      vi.mocked(getGuestTurns).mockResolvedValue([]);
      throw new ApiError('This message is not waiting on a translation.', 409);
    });
    await press('Retry');
    expect(sendErrorText()).toBe('Couldn’t retry the translation: This message is not waiting on a translation.');
    expect(page()).not.toContain(WORDS);
  });

  it('Cancel withdraws it and puts the words back in the composer', async () => {
    await visitHeld([failed]);
    vi.mocked(cancelGuestTurn).mockImplementation(async () => {
      vi.mocked(getGuestTurns).mockResolvedValue([]);
      return { ok: true };
    });
    await press('Cancel');
    expect(vi.mocked(cancelGuestTurn)).toHaveBeenCalledWith(encodeId(SESSION), 't9');
    expect(q('.chat-translate-foot')).toBeNull();
    expect(composerBox().value).toBe(WORDS);
  });

  it('a message sent here is drawn once, even when the list carries it before the send is answered', async () => {
    const es = await visitHeld([]);
    let answer!: (v: { turnId: string; revived: boolean; placement: 'queued' }) => void;
    vi.mocked(sendGuestTurn).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await typeAndSend(WORDS);
    await changed(es, [translating]);
    expect(page().split(WORDS).length - 1).toBe(1);
    await act(async () => answer({ turnId: 't9', revived: false, placement: 'queued' }));
    await settle();
    expect(page().split(WORDS).length - 1).toBe(1);
    expect(q('.chat-translate-chip')?.textContent).toBe('Translating…');
    expect(q('.chat-queued-meta')).toBeNull();
  });

  it('without a stream the list is read by polling, an ended session’s translating message included', async () => {
    vi.stubGlobal('EventSource', undefined);
    vi.useFakeTimers();
    try {
      vi.mocked(getGuestSession).mockResolvedValue(head('ENDED'));
      vi.mocked(getGuestEventsAfter).mockImplementation(async () => now('ENDED', []));
      vi.mocked(getGuestTurns).mockResolvedValue([translating]);
      await visitWithFakeClock();
      expect(q('.chat-translate-chip')?.textContent).toBe('Translating…');
      vi.mocked(getGuestTurns).mockResolvedValue([failed]);
      await tick(4_000);
      expect(foot()).toContain('Send as written');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the guest page’s first address', () => {
  it('`/g/<id>` goes to `/sessions/<id>`, the one address a shared session has (board 11, D8)', async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    const id = encodeId(SESSION);
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={[`/g/${id}`]}>
          <Routes>
            <Route path="/g/:sessionId" element={<GuestLinkRedirect />} />
            <Route path="/sessions/:id" element={<div id="landed">landed</div>} />
          </Routes>
        </MemoryRouter>,
      );
    });
    expect(container.querySelector('#landed')).not.toBeNull();
  });
});

describe('guest role of SessionComposer (project 3504qZwKVUy7ccEQYo3HR, D1–D5)', { timeout: 30_000 }, () => {
  it('D1: draws no mode, model, effort, account, usage, context, Stop, + menu, non-image file input, translation tag, shell, slash or @/# menus', async () => {
    // Even if the guest has their own Translation enabled, the guest composer must not show the guest's own tag.
    mePreferences = { translationEnabled: true, translationLanguage: 'zh-Hans', translationAgentLanguage: 'en' };
    vi.mocked(getGuestSession).mockResolvedValue(head('RUNNING', { permissionMode: 'acceptEdits' }));
    await visit();

    const box = q('.composer-box')!;
    expect(box).not.toBeNull();
    expect(box.querySelector('.orbit-select')).toBeNull();
    expect(box.querySelector('.composer-model-chip')).toBeNull();
    expect(box.querySelector('.composer-account')).toBeNull();
    expect(box.querySelector('.composer-usage')).toBeNull();
    expect(box.querySelector('.composer-context')).toBeNull();
    expect(box.querySelector('.composer-translation-tag')).toBeNull();
    expect(box.querySelector('[aria-label="Stop"]')).toBeNull();
    expect(box.querySelector('[aria-label="Add attachment"]')).toBeNull();
    expect([...box.querySelectorAll('input[type="file"]')]).toHaveLength(1);
    expect(limitsLine()).toBe('Lin Wei’s agent · Accept edits · Lin Wei approves risky steps');

    // Leading ! does not enter shell mode.
    await typeIntoComposer('!rm -rf /');
    expect(q('.composer-box-shell')).toBeNull();
    expect(q('.composer-shell-btn')).toBeNull();

    // Leading / does not open a slash menu.
    await typeIntoComposer('/compact');
    expect(q('.composer-slash-menu')).toBeNull();

    // @ and # do not open reference menus or fire owner search/project/workspace API calls.
    await typeIntoComposer('@orbit');
    await settle();
    expect(q('.composer-ref-menu')).toBeNull();
    await typeIntoComposer('#project');
    await settle();
    expect(q('.composer-ref-menu')).toBeNull();
    const calledPaths = vi.mocked(api).mock.calls.map(([p]) => p);
    expect(calledPaths.every((p) => p === '/users/me')).toBe(true);
  });

  it('D3: read-only limits line formats each permission mode and omits the mode segment when absent', () => {
    expect(guestLimitsLine('Lin Wei', 'auto')).toBe('Lin Wei’s agent · Auto · Lin Wei approves risky steps');
    expect(guestLimitsLine('Lin Wei', 'default')).toBe('Lin Wei’s agent · Default · Lin Wei approves risky steps');
    expect(guestLimitsLine('Lin Wei', 'plan')).toBe('Lin Wei’s agent · Plan · Lin Wei approves risky steps');
    expect(guestLimitsLine('Lin Wei', 'acceptEdits')).toBe('Lin Wei’s agent · Accept edits · Lin Wei approves risky steps');
    expect(guestLimitsLine('Lin Wei', 'dontAsk')).toBe("Lin Wei’s agent · Don't ask · Lin Wei approves risky steps");
    expect(guestLimitsLine('Lin Wei', 'bypassPermissions')).toBe('Lin Wei’s agent · Bypass · Lin Wei approves risky steps');
    expect(guestLimitsLine('Lin Wei', null)).toBe('Lin Wei’s agent · Lin Wei approves risky steps');
    expect(guestLimitsLine('Lin Wei', undefined)).toBe('Lin Wei’s agent · Lin Wei approves risky steps');
  });

  it('✦ Optimize calls the guest route, shows the card, and unedited Use sends skipTranslation / optimizedTranslation', async () => {
    vi.mocked(getGuestSession).mockResolvedValue(head('AWAITING_INPUT'));
    vi.mocked(sendGuestTurn).mockResolvedValue({ turnId: 't9', revived: false });
    vi.mocked(optimizeGuestPrompt).mockResolvedValue({
      text: 'Please retry only tests tagged @flaky, at most twice.',
      segments: [{ text: 'Please retry only tests tagged @flaky, at most twice.', added: true }],
      language: 'en',
      contextUsed: [{ kind: 'TURNS', count: 2 }],
    });
    await visit();

    const optBtn = q<HTMLButtonElement>('.composer-optimize')!;
    expect(optBtn.disabled).toBe(true);
    await typeIntoComposer('retry the flaky ones');
    expect(optBtn.disabled).toBe(false);

    await act(async () => {
      optBtn.click();
    });
    await settle();
    expect(vi.mocked(optimizeGuestPrompt)).toHaveBeenCalledWith(
      encodeId(SESSION),
      { draft: 'retry the flaky ones' },
      expect.any(AbortSignal),
    );
    expect(vi.mocked(optimizePrompt)).not.toHaveBeenCalled();
    expect(q('.composer-optimized')?.textContent).toContain('Please retry only tests tagged @flaky, at most twice.');
    expect(q('.composer-optimized')?.textContent).toContain("this session's last 2 turns");

    // Press Use -> inserts text -> unedited send carries skipTranslation: true.
    await act(async () => {
      q<HTMLButtonElement>('.composer-optimized-use')!.click();
    });
    await settle();
    expect(composerBox().value).toBe('Please retry only tests tagged @flaky, at most twice.');
    await act(async () => {
      sendButton().click();
    });
    await settle();
    expect(vi.mocked(sendGuestTurn).mock.calls[0]![1]).toMatchObject({
      content: 'Please retry only tests tagged @flaky, at most twice.',
      skipTranslation: true,
    });

    // With a gloss (owner Translation on): card opens in guest's language, Use inserts gloss, unedited send carries optimizedTranslation.
    vi.mocked(optimizeGuestPrompt).mockResolvedValue({
      text: 'Show me the diff before applying.',
      gloss: 'Show diff first (gloss)',
      segments: [{ text: 'Show me the diff before applying.', added: false }],
      language: 'en',
      contextUsed: [{ kind: 'TURNS', count: 2 }],
    });
    await typeIntoComposer('diff first');
    await act(async () => {
      q<HTMLButtonElement>('.composer-optimize')!.click();
    });
    await settle();
    expect(q('.composer-optimized-text')?.textContent).toBe('Show diff first (gloss)');
    await act(async () => {
      q<HTMLButtonElement>('.composer-optimized-use')!.click();
    });
    await settle();
    expect(composerBox().value).toBe('Show diff first (gloss)');
    await act(async () => {
      sendButton().click();
    });
    await settle();
    expect(vi.mocked(sendGuestTurn).mock.calls[1]![1]).toMatchObject({
      content: 'Show diff first (gloss)',
      optimizedTranslation: 'Show me the diff before applying.',
    });
    expect(vi.mocked(sendGuestTurn).mock.calls[1]![1].skipTranslation).toBeUndefined();
  });

  it('✦ Optimize hides when the guest turned their switch off or the server has no key', async () => {
    mePreferences = { promptOptimizer: false };
    vi.mocked(getGuestSession).mockResolvedValue(head('AWAITING_INPUT'));
    await visit();
    expect(q('.composer-optimize')).toBeNull();
  });

  it('✦ Optimize 429 daily-limit refusal shows on the card without Try again, and 404 closes the card and flips the page to not shared', async () => {
    vi.mocked(getGuestSession).mockResolvedValue(head('AWAITING_INPUT'));
    vi.mocked(optimizeGuestPrompt).mockRejectedValueOnce(
      new ApiError(
        'You’ve optimized 100 drafts in this conversation today, the most a guest can. Try again after midnight UTC.',
        429,
        'PROMPT_OPTIMIZER_DAILY_LIMIT',
      ),
    );
    await visit();
    await typeIntoComposer('retry the flaky ones');
    await act(async () => {
      q<HTMLButtonElement>('.composer-optimize')!.click();
    });
    await settle();
    const alert = q('.composer-optimize-failed')!;
    expect(alert).not.toBeNull();
    expect(alert.textContent).toContain('100 drafts in this conversation today');
    expect(alert.textContent).not.toContain('Try again.');
    expect(alert.querySelector('.composer-optimize-link')).toBeNull();
    // Dismiss closes the refusal card.
    await act(async () => {
      alert.querySelector<HTMLButtonElement>('.composer-optimized-close')!.click();
    });
    expect(q('.composer-optimize-failed')).toBeNull();

    // Now a 404 closes the card and flips the page to 'no longer shared'.
    vi.mocked(optimizeGuestPrompt).mockRejectedValueOnce(new ApiError(GUEST_NOT_SHARED, 404));
    await act(async () => {
      q<HTMLButtonElement>('.composer-optimize')!.click();
    });
    await settle();
    expect(q('.composer-optimize-failed')).toBeNull();
    expect(q('.share-state-title')?.textContent).toBe(GUEST_NOT_SHARED);
  });

  it('reply-to quote: clicking Reply arms the banner, Esc or × cancels it, and sending prepends the blockquote', async () => {
    vi.mocked(getGuestSession).mockResolvedValue(head('AWAITING_INPUT'));
    vi.mocked(sendGuestTurn).mockResolvedValue({ turnId: 't9', revived: false });
    await visit();

    const replyBtns = [...container.querySelectorAll<HTMLButtonElement>('.chat-reply-btn')];
    expect(replyBtns.length).toBeGreaterThanOrEqual(2);
    // Click Reply on the assistant message ("I’d retry only tests tagged @flaky, at most twice.").
    const assistantReplyBtn = q<HTMLButtonElement>('.chat-assistant-meta .chat-reply-btn')!;
    await act(async () => {
      assistantReplyBtn.click();
    });
    expect(q('.composer-replyto-text')?.textContent).toBe(
      'Replying to: "I’d retry only tests tagged @flaky, at most twice."',
    );

    // Cancel clears the banner.
    await act(async () => {
      q<HTMLButtonElement>('.composer-replyto-cancel')!.click();
    });
    expect(q('.composer-replyto')).toBeNull();

    // Arm again and send a reply: sends a Markdown blockquote followed by the guest's words.
    await act(async () => {
      assistantReplyBtn.click();
    });
    await typeAndSend('Make the cap configurable.');
    expect(q('.composer-replyto')).toBeNull();
    expect(vi.mocked(sendGuestTurn).mock.calls[0]![1].content).toBe(
      '> I’d retry only tests tagged @flaky, at most twice.\n\nMake the cap configurable.',
    );
  });

  it('↑/↓ recalls ONLY the guest’s own earlier messages, never the owner’s, another guest’s, or owner localStorage history', async () => {
    // Seed the owner's localStorage history key for the same session id: guest must NEVER see it.
    localStorage.setItem(`orbit.composerHistory:${encodeId(SESSION)}`, JSON.stringify(['Owner secret draft']));
    vi.mocked(getGuestSession).mockResolvedValue(head('AWAITING_INPUT'));
    vi.mocked(sendGuestTurn).mockResolvedValue({ turnId: 't9', revived: false });
    await visit();

    // Send one new message from this guest so there are two own messages: Event #3 (Alice Chen) + this new one.
    await typeAndSend('Also print which seed failed.');
    const box = composerBox();
    await typeIntoComposer('working draft');
    box.selectionStart = box.selectionEnd = 0;

    // First ArrowUp -> newest own message.
    await act(async () => {
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
    });
    expect(box.value).toBe('Also print which seed failed.');

    // Second ArrowUp -> Alice's earlier message from the transcript (Event #3).
    box.selectionStart = box.selectionEnd = 0;
    await act(async () => {
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
    });
    expect(box.value).toBe('Twice is fine, but CI should fail if the same test needed a retry three runs in a row.');

    // Third ArrowUp -> stays at Alice's oldest message; never steps into Lin Wei's (#1), Ravi's (#4), or Owner secret draft.
    box.selectionStart = box.selectionEnd = 0;
    await act(async () => {
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
    });
    expect(box.value).toBe('Twice is fine, but CI should fail if the same test needed a retry three runs in a row.');
    expect(box.value).not.toContain('Owner secret draft');
    expect(box.value).not.toContain('Can we give pg specs');
    expect(box.value).not.toContain('And list them in the summary.');

    // ArrowDown twice restores the draft in progress.
    box.selectionStart = box.selectionEnd = box.value.length;
    await act(async () => {
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    });
    expect(box.value).toBe('Also print which seed failed.');
    box.selectionStart = box.selectionEnd = box.value.length;
    await act(async () => {
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    });
    expect(box.value).toBe('working draft');
  });

  it('queue/steer/cancel: Alt+Enter queues for next turn, Steer posts to the guest door steer route', async () => {
    vi.mocked(getGuestSession).mockResolvedValue(head('RUNNING'));
    vi.mocked(sendGuestTurn).mockResolvedValue({ turnId: 't9', revived: false, placement: 'queued' });
    vi.mocked(steerGuestTurn).mockResolvedValue({ turnId: 't9', seq: 5, kind: 'steer', placement: 'steer' });
    await visit();

    await typeIntoComposer('Check the timeout value too');
    await act(async () => {
      composerBox().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', altKey: true, bubbles: true, cancelable: true }));
    });
    await settle();
    expect(vi.mocked(sendGuestTurn).mock.calls[0]![1]).toMatchObject({
      content: 'Check the timeout value too',
      intent: 'NEXT_TURN',
    });
    expect(q('.chat-queued-tag')?.textContent).toBe('Queued for next turn');

    // Steer button sits beside Cancel and posts to POST /guest-sessions/:id/turns/:turnId/steer.
    const steerLink = [...container.querySelectorAll('.chat-queued-meta a')].find((a) => a.textContent === 'Steer')!;
    expect(steerLink).toBeDefined();
    await act(async () => {
      steerLink.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await settle();
    expect(vi.mocked(steerGuestTurn)).toHaveBeenCalledWith(encodeId(SESSION), 't9');
    expect(q('.chat-queued-tag')?.textContent).toBe('Sending…');
  });

  it('steer refusal: 409 CURRENT_WORK_UNAVAILABLE keeps the message queued with an explanation; 404 flips to not shared', async () => {
    vi.mocked(getGuestSession).mockResolvedValue(head('RUNNING'));
    vi.mocked(sendGuestTurn).mockResolvedValue({ turnId: 't9', revived: false, placement: 'queued' });
    vi.mocked(steerGuestTurn).mockRejectedValueOnce(
      new ApiError('No running turn', 409, 'CURRENT_WORK_UNAVAILABLE', { reason: 'TURN_ENDED' }),
    );
    await visit();

    await typeAndSend('Hold on');
    const clickSteer = async () => {
      const steerLink = [...container.querySelectorAll('.chat-queued-meta a')].find((a) => a.textContent === 'Steer')!;
      await act(async () => {
        steerLink.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
      await settle();
    };
    await clickSteer();
    expect(sendErrorText()).toBe('The turn is over or being stopped. It stays queued for the next turn.');
    expect(q('.chat-queued-tag')?.textContent).toBe('Queued for next turn');

    vi.mocked(steerGuestTurn).mockRejectedValueOnce(new ApiError(GUEST_NOT_SHARED, 404));
    await clickSteer();
    expect(q('.share-state-title')?.textContent).toBe(GUEST_NOT_SHARED);
  });
});

describe('messages still waiting to be delivered', { timeout: 30_000 }, () => {
  const queued = (turnId: string, content: string, from?: string) => ({
    turnId, content, createdAt: ts, attachments: [],
    ...(from ? { externalSender: { source: 'ORBIT_GUEST' as const, name: from } } : {}),
  });
  const tags = () => [...container.querySelectorAll('.chat-queued-tag')].map((el) => el.textContent);

  it('a session whose opening is still queued opens on it, marked Queued, rather than blank', async () => {
    vi.mocked(getGuestSession).mockResolvedValue(head('RUNNING', {
      events: [],
      queued: [
        queued('q1', 'Why is this picture not rendered?'),
        queued('q2', 'Could you check the second one too?', 'Alice Chen'),
        queued('q3', 'And the third.', 'Ravi Kumar'),
      ],
    }));
    await visit();
    expect(page()).toContain('Why is this picture not rendered?');
    expect(page()).toContain('And the third.');
    // The reader's own are drawn from their own list (GET /guest-sessions/:id/turns, empty here), with its actions.
    expect(page()).not.toContain('Could you check the second one too?');
    expect(tags()).toEqual(['Queued', 'Queued']);
    // The owner's words unheaded, another guest's From <name>: as their echoes will be.
    expect([...container.querySelectorAll('.chat-user-from')].map((el) => el.textContent)).toEqual(['From Ravi Kumar']);
  });

  it('a queued message whose echo is already in the transcript is drawn once, as the transcript draws it', async () => {
    vi.mocked(getGuestSession).mockResolvedValue(head('RUNNING', {
      events: [user(1, 'Why is this picture not rendered?')],
      queued: [queued('t1', 'Why is this picture not rendered?'), queued('q2', 'Next question.')],
    }));
    await visit();
    expect(page().split('Why is this picture not rendered?').length - 1).toBe(1);
    expect(page()).toContain('Next question.');
    expect(tags()).toEqual(['Queued']);
  });
});

describe('sanitized read-only timeline markers in the guest view', { timeout: 30_000 }, () => {
  it('renders questions, rulings, mode changes, and decision/merge receipts read-only without commitTokens or owner controls', async () => {
    const DIRTY_TOKEN = 'commit_tok_secret_guest_888';
    const markers = [
      {
        id: 'closed_question:gq1',
        kind: 'closed_question',
        refId: 'gq1',
        at: '2026-11-12T10:02:10.000Z',
        afterSeq: 1,
        commitToken: DIRTY_TOKEN,
        summary: {
          title: 'Use retry budget on flaky specs?',
          outcome: 'ANSWERED',
          detail: 'Limit to two retries.',
        },
      },
      {
        id: 'project_ruling:gr1',
        kind: 'project_ruling',
        refId: 'gr1',
        at: '2026-11-12T10:02:20.000Z',
        afterSeq: 2,
        summary: {
          title: 'Fail CI after three consecutive flaky runs',
          outcome: 'LIVE',
          detail: 'Three runs in a row fails the build.',
        },
      },
      {
        id: 'permission_mode_change:2',
        kind: 'permission_mode_change',
        refId: '2',
        at: '2026-11-12T10:02:30.000Z',
        afterSeq: 3,
        summary: {
          title: 'Permission mode changed to acceptEdits',
          outcome: 'acceptEdits',
          meta: { seq: 2, fromMode: 'default', toMode: 'acceptEdits', cause: 'OWNER_PICK' },
        },
      },
      {
        id: 'promotion_receipt:gp1',
        kind: 'promotion_receipt',
        refId: 'gp1',
        at: '2026-11-12T10:02:40.000Z',
        afterSeq: 4,
        summary: {
          title: 'Merged into main',
          outcome: 'MERGED',
          detail: 'f00ba77',
        },
      },
      {
        id: 'owner_request:gor1',
        kind: 'owner_request',
        refId: 'gor1',
        at: '2026-11-12T10:02:50.000Z',
        afterSeq: 4,
        summary: {
          title: 'Secret owner action',
          outcome: 'PENDING',
          live: true,
        },
      },
    ] as unknown as TimelineMarker[];

    vi.mocked(getGuestSession).mockResolvedValue(head('AWAITING_INPUT', { markers }));
    await visit();

    const rendered = [...container.querySelectorAll<HTMLElement>('[data-timeline-marker]')];
    expect(rendered.map((el) => el.dataset.timelineMarker)).toEqual([
      'closed_question:gq1',
      'project_ruling:gr1',
      'permission_mode_change:2',
      'promotion_receipt:gp1',
    ]);
    const text = page();
    expect(text).toContain('Use retry budget on flaky specs?');
    expect(text).toContain('Fail CI after three consecutive flaky runs');
    expect(text).toContain('Permission mode changed to acceptEdits');
    expect(text).toContain('Merged into main');
    expect(text).not.toContain('Secret owner action');
    expect(container.innerHTML).not.toContain(DIRTY_TOKEN);
    expect(container.innerHTML).not.toContain('commitToken');
    for (const el of rendered) {
      expect(el.querySelectorAll('button, a')).toHaveLength(0);
    }
  });
});
