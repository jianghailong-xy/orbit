// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, fetchAttachmentObjectUrl } from '../api';
import { extractSentDriveVideos } from '../lib/drive';
import { ExpiredAttachmentError } from '../lib/evidenceFiles';
import { playableVideoUrl } from '../lib/userFile';
import { type RunEvent, Transcript } from './Transcript';

/** A video someone sent plays in their bubble; whatever cannot play is the download chip it always was. */

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: vi.fn(),
  fetchAttachmentObjectUrl: vi.fn(),
}));
vi.mock('../lib/userFile', async (original) => ({
  ...(await original<typeof import('../lib/userFile')>()),
  playableVideoUrl: vi.fn(),
}));

const apiMock = vi.mocked(api);
const read = vi.mocked(fetchAttachmentObjectUrl);
const playable = vi.mocked(playableVideoUrl);

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  apiMock.mockReset();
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

async function sent(
  attachments: { id: string; mime: string; name: string }[],
  text = 'Look at this',
): Promise<void> {
  const events: RunEvent[] = [
    { seq: 1, type: 'user', payload: { text, attachments }, ts: '2026-12-04T00:00:00.000Z' } as unknown as RunEvent,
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

  it('plays a sent Drive video path above the bubble and strips the trailing path from the words', async () => {
    apiMock.mockImplementation(async (url: string) => {
      if (url.startsWith('/drive/resolve?')) {
        return {
          id: 'dv1',
          parentId: null,
          kind: 'FILE',
          name: '6682.mov',
          sizeBytes: 18_400_000,
          path: '/6682.mov',
          trashedAt: null,
        };
      }
      if (url === '/drive/entries/dv1/download-link') {
        return { path: '/api/drive/dl/play-6682', expiresAt: '2027-01-02T18:00:00.000Z' };
      }
      throw new Error(`unexpected ${url}`);
    });
    await sent(
      [],
      '是否可以像图 3 一样，在处理的时候更新下状态，请思考下这里的设计 /home/orbit/Drive/6682.mov',
    );
    const video = container.querySelector('video.chat-video');
    expect(video?.getAttribute('src')).toBe('/api/drive/dl/play-6682');
    expect(video?.getAttribute('aria-label')).toBe('6682.mov');
    expect(container.querySelector('.chat-user')?.textContent).toBe(
      '是否可以像图 3 一样，在处理的时候更新下状态，请思考下这里的设计',
    );
  });

  it('falls back to a Drive card when a sent Drive video cannot decode or has gone', async () => {
    apiMock.mockRejectedValue(new Error('not found'));
    await sent([], '/home/orbit/Drive/gone.mov');
    expect(container.querySelector('video')).toBeNull();
    expect(container.querySelector('.drive-file-card.gone')?.textContent).toContain('gone.mov');
  });

  it('extracts Drive video paths with spaces and suffixes while leaving shell and code untouched', () => {
    expect(
      extractSentDriveVideos(
        'Check /home/orbit/Drive/notes.md and /home/orbit/Drive/Orbit UI/Screen Recording (2).MOV /home/orbit/Drive/clip.mp4 ',
      ),
    ).toEqual({
      videos: [
        { path: '/Orbit UI/Screen Recording (2).MOV', name: 'Screen Recording (2).MOV' },
        { path: '/clip.mp4', name: 'clip.mp4' },
      ],
      text: 'Check /home/orbit/Drive/notes.md and',
    });
    expect(extractSentDriveVideos('Watch ~/Drive/6682.mov for the transition')).toEqual({
      videos: [{ path: '/6682.mov', name: '6682.mov' }],
      text: 'Watch ~/Drive/6682.mov for the transition',
    });
    expect(extractSentDriveVideos('!ffprobe /home/orbit/Drive/6682.mov').videos).toEqual([]);
    expect(extractSentDriveVideos('`/home/orbit/Drive/6682.mov`').videos).toEqual([]);
  });
});
