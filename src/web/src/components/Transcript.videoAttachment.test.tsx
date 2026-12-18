// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchAttachmentObjectUrl } from '../api';
import { ExpiredAttachmentError } from '../lib/evidenceFiles';
import { playableVideoUrl } from '../lib/userFile';
import { type RunEvent, Transcript } from './Transcript';

/** A video someone sent plays in their bubble; whatever cannot play is the download chip it always was. */

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  fetchAttachmentObjectUrl: vi.fn(),
}));
vi.mock('../lib/userFile', async (original) => ({
  ...(await original<typeof import('../lib/userFile')>()),
  playableVideoUrl: vi.fn(),
}));

const read = vi.mocked(fetchAttachmentObjectUrl);
const playable = vi.mocked(playableVideoUrl);

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  read.mockReset();
  playable.mockReset();
  URL.revokeObjectURL = vi.fn();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function sent(attachments: { id: string; mime: string; name: string }[]): Promise<void> {
  const events: RunEvent[] = [
    { seq: 1, type: 'user', payload: { text: 'Look at this', attachments }, ts: '2026-12-04T00:00:00.000Z' } as unknown as RunEvent,
  ];
  await act(async () => root.render(<MemoryRouter><Transcript events={events} /></MemoryRouter>));
  for (let turn = 0; turn < 6; turn += 1) {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  }
}

describe('a video in a sent message', () => {
  it('plays in the bubble, not as a download chip', async () => {
    read.mockResolvedValue('blob:inert');
    playable.mockResolvedValue('blob:video');
    await sent([{ id: 'v1', mime: 'video/mp4', name: '0.mp4' }]);
    const video = container.querySelector('video.chat-video');
    expect(video?.getAttribute('src')).toBe('blob:video');
    expect(video?.getAttribute('aria-label')).toBe('0.mp4');
    expect(video?.hasAttribute('controls')).toBe(true);
    expect(playable).toHaveBeenCalledWith('blob:inert', 'video/mp4');
    expect(URL.revokeObjectURL, 'the inert copy is let go once relabelled').toHaveBeenCalledWith('blob:inert');
    expect(container.querySelector('.chat-file')).toBeNull();
  });

  it('is the download chip when its bytes would not load', async () => {
    read.mockRejectedValue(new ExpiredAttachmentError(null));
    await sent([{ id: 'v1', mime: 'video/quicktime', name: 'clip.mov' }]);
    expect(container.querySelector('video')).toBeNull();
    expect(container.querySelector('.chat-file-name')?.textContent).toBe('clip.mov');
  });

  it('is the download chip when this browser cannot decode it', async () => {
    read.mockResolvedValue('blob:inert');
    playable.mockResolvedValue('blob:video');
    await sent([{ id: 'v1', mime: 'video/x-matroska', name: 'clip.mkv' }]);
    await act(async () => container.querySelector('video')!.dispatchEvent(new Event('error')));
    expect(container.querySelector('video')).toBeNull();
    expect(container.querySelector('.chat-file-name')?.textContent).toBe('clip.mkv');
  });

  it('leaves other files as chips', async () => {
    await sent([{ id: 'd1', mime: 'application/pdf', name: 'report.pdf' }]);
    expect(container.querySelector('video')).toBeNull();
    expect(read).not.toHaveBeenCalled();
    expect(container.querySelector('.chat-file-name')?.textContent).toBe('report.pdf');
  });
});
