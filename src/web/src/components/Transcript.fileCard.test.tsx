// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchAttachmentObjectUrl } from '../api';
import { ExpiredAttachmentError } from '../lib/evidenceFiles';
import { saveUserFile } from '../lib/userFile';
import { type RunEvent, Transcript } from './Transcript';

/**
 * A file sent with a message is drawn as a file card (docs/mocks/chat-file-attachment, option A): a badge for its kind, the
 * name, and the kind — or what is happening to it — under the name. A file a reply links in its text keeps the inline chip.
 */

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  fetchAttachmentObjectUrl: vi.fn(),
}));
vi.mock('../lib/userFile', async (original) => ({
  ...(await original<typeof import('../lib/userFile')>()),
  saveUserFile: vi.fn(),
}));

const read = vi.mocked(fetchAttachmentObjectUrl);
const saved = vi.mocked(saveUserFile);

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // A date in another year is drawn with its year, so the clock stays in the year of these dates.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-03T00:00:00.000Z') });
  read.mockReset();
  saved.mockReset();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

async function settle(): Promise<void> {
  for (let turn = 0; turn < 6; turn += 1) {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  }
}

async function draw(events: RunEvent[]): Promise<void> {
  await act(async () => root.render(<MemoryRouter><Transcript events={events} /></MemoryRouter>));
  await settle();
}

const sent = (attachments: { id: string; mime?: string; name?: string }[]): RunEvent =>
  ({ seq: 1, type: 'user', payload: { text: 'debug it', attachments }, ts: '2026-12-06T00:00:00.000Z' }) as unknown as RunEvent;

const cards = (): HTMLElement[] => [...container.querySelectorAll<HTMLElement>('.chat-file.is-card')];
const face = (card: HTMLElement) => ({
  badge: card.querySelector('.chat-file-icon')?.textContent,
  tone: [...card.querySelector('.chat-file-icon')!.classList].find((c) => c.startsWith('is-')),
  name: card.querySelector('.chat-file-name')?.textContent,
  line: card.querySelector('.chat-file-kind')?.textContent,
});

describe('a file sent with a message', () => {
  it('is a card naming the file and its kind', async () => {
    await draw([sent([
      { id: 'log', mime: 'text/plain', name: 'build-2026-12-05.log' },
      { id: 'pdf', mime: 'application/pdf', name: 'Q4 invoice.pdf' },
    ])]);
    expect(cards().map(face)).toEqual([
      { badge: 'LOG', tone: 'is-grey', name: 'build-2026-12-05.log', line: 'Log file' },
      { badge: 'PDF', tone: 'is-red', name: 'Q4 invoice.pdf', line: 'PDF document' },
    ]);
    expect(cards()[0].getAttribute('aria-label')).toBe('Preview build-2026-12-05.log');
  });

  it('says Untitled file for a file sent without a name, never the bare word "file"', async () => {
    await draw([sent([{ id: 'anon', mime: 'application/zip' }])]);
    expect(cards().map(face)).toEqual([{ badge: 'ZIP', tone: 'is-brown', name: 'Untitled file', line: 'Archive' }]);
  });

  it('says on its second line that a download failed, and saves it on a retry that works', async () => {
    read.mockRejectedValueOnce(new Error('attachment zip: 500'));
    await draw([sent([{ id: 'zip', mime: 'application/zip', name: 'build.zip' }])]);
    await act(async () => cards()[0].click());
    await settle();
    expect(face(cards()[0]).line).toBe("Couldn't download · Click to retry");
    expect(cards()[0].className).toContain('is-error');
    read.mockResolvedValueOnce('blob:test/zip');
    await act(async () => cards()[0].click());
    await settle();
    expect(saved).toHaveBeenCalledWith('blob:test/zip', 'build.zip');
    expect(face(cards()[0]).line).toBe('Archive');
  });

  it('says it expired on its second line once its bytes have gone', async () => {
    // The page adds the year to a date outside the current one: read this in the year of the date it sets.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-06T12:00:00.000Z') });
    read.mockRejectedValue(new ExpiredAttachmentError('2026-09-14T12:00:00.000Z'));
    await draw([sent([{ id: 'zip', mime: 'application/zip', name: 'logs-bundle.zip' }])]);
    await act(async () => cards()[0].click());
    await settle();
    expect(cards()[0].tagName).toBe('SPAN');
    expect(cards()[0].className).toContain('is-expired');
    expect(face(cards()[0]).line).toBe('Expired Sep 14');
  });

  it('leaves a file a reply links in its text as the inline chip', async () => {
    await draw([{ seq: 1, type: 'assistant', payload: { text: 'See [report.pdf](orbit-attachment:doc "report.pdf").' }, ts: '2026-12-06T00:00:00.000Z' } as unknown as RunEvent]);
    expect(container.querySelector('.chat-file')).not.toBeNull();
    expect(cards()).toEqual([]);
  });
});
