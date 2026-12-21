// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchAttachmentObjectUrl } from '../api';
import { type RunEvent, Transcript } from './Transcript';

/**
 * A picture whose size an event states (a message's `attachments[]` item, a reply's `imageSizes`) is drawn, while its
 * bytes load, as a placeholder at the size the picture will have: its own width, capped as the picture is, at its aspect
 * ratio, in the button box the picture will sit in. jsdom lays nothing out, so this holds the style that reserves the
 * size; `ui-migration/transcript-image.browser.mjs` measures it in a browser. A picture with no stored size, and a sent
 * image in a grid of square tiles, keep the fixed placeholder.
 */

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  fetchAttachmentObjectUrl: vi.fn(),
}));

const read = vi.mocked(fetchAttachmentObjectUrl);

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  read.mockReset();
  read.mockReturnValue(new Promise<string>(() => {})); // a cold open: the bytes never arrive in these tests
  URL.revokeObjectURL = vi.fn();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function open(...payloads: Array<[string, Record<string, unknown>]>): Promise<void> {
  const events = payloads.map(([type, payload], index) => (
    { seq: index + 1, type, payload, ts: '2026-12-21T09:00:00.000Z' } as unknown as RunEvent
  ));
  await act(async () => root.render(<MemoryRouter><Transcript events={events} /></MemoryRouter>));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
}

describe('a picture with a stored size, while its bytes load', () => {
  it("reserves a reply's picture at its own size, capped as the picture is, in the box its button will be", async () => {
    await open(['assistant', { text: 'The chart:\n\n![chart](orbit-attachment:pic)', imageSizes: { pic: { width: 1600, height: 900 } } }]);
    const box = container.querySelector<HTMLElement>('.md-image-loading')!;
    expect(box.dataset.reservedSize).toBe('1600x900');
    expect(box.style.width).toBe('calc(min(1600px, (var(--image-max-h) - var(--image-border, 0px)) * 1.7777777777777777) + var(--image-border, 0px))');
    expect(box.style.aspectRatio).toBe('auto 1600 / 900');
    expect(box.style.height).toBe('auto');
    expect(box.parentElement!.className).toBe('chat-image-btn chat-image-reserved');
  });

  it('reserves an image link to a picture the same way', async () => {
    await open(['assistant', { text: '[shot.png](orbit-attachment:pic "shot.png")', imageSizes: { pic: { width: 900, height: 1600 } } }]);
    const box = container.querySelector<HTMLElement>('.md-image-loading')!;
    expect(box.dataset.reservedSize).toBe('900x1600');
    expect(box.style.aspectRatio).toBe('auto 900 / 1600');
  });

  it("reserves a message's one sent image from its attachments[] item", async () => {
    await open(['user', { text: 'This one', attachments: [{ id: 'sent', mime: 'image/png', width: 800, height: 600 }] }]);
    const box = container.querySelector<HTMLElement>('.chat-image-loading')!;
    expect(box.dataset.reservedSize).toBe('800x600');
    expect(box.classList.contains('chat-image')).toBe(true);
    expect(box.style.width).toBe('calc(min(800px, (var(--image-max-h) - var(--image-border, 0px)) * 1.3333333333333333) + var(--image-border, 0px))');
  });

  it('finds a size another event stated, as an id is the same picture wherever it is linked', async () => {
    await open(
      ['user', { text: 'This one', attachments: [{ id: 'sent', mime: 'image/png', width: 800, height: 600 }] }],
      ['assistant', { text: 'Here it is again: ![again](orbit-attachment:sent)' }],
    );
    expect(container.querySelector<HTMLElement>('.md-image-loading')!.dataset.reservedSize).toBe('800x600');
  });
});

describe('a picture as before', () => {
  it('keeps the fixed placeholder when no event states its size', async () => {
    await open(['assistant', { text: '![old](orbit-attachment:old)' }], ['user', { text: 'x', attachments: [{ id: 'a', mime: 'image/png' }] }]);
    for (const box of container.querySelectorAll<HTMLElement>('.md-image-loading, .chat-image-loading')) {
      expect(box.dataset.reservedSize).toBeUndefined();
      expect(box.getAttribute('style')).toBeNull();
      expect(box.parentElement!.classList.contains('chat-image-reserved')).toBe(false);
    }
    expect(container.querySelectorAll('.md-image-loading, .chat-image-loading')).toHaveLength(2);
  });

  it("keeps a grid's square tiles, which are their final size already", async () => {
    await open(['user', {
      text: 'Two',
      attachments: [
        { id: 'a', mime: 'image/png', width: 800, height: 600 },
        { id: 'b', mime: 'image/png', width: 600, height: 800 },
      ],
    }]);
    const boxes = container.querySelectorAll<HTMLElement>('.chat-images-grid .chat-image-loading');
    expect(boxes).toHaveLength(2);
    for (const box of boxes) expect(box.getAttribute('style')).toBeNull();
  });

  it('ignores a stated size that is not two positive whole numbers', async () => {
    await open(['assistant', { text: '![x](orbit-attachment:x)', imageSizes: { x: { width: 0, height: 10 } } }]);
    expect(container.querySelector<HTMLElement>('.md-image-loading')!.getAttribute('style')).toBeNull();
  });
});
