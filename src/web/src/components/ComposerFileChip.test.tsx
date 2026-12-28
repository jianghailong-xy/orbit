// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ComposerFileChip } from './ComposerFileChip';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const own = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => 'blob:clip');
  URL.revokeObjectURL = vi.fn();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  URL.createObjectURL = own.create;
  URL.revokeObjectURL = own.revoke;
  vi.restoreAllMocks();
});

const card = () => host.querySelector('.composer-file.is-card');
const parts = () => [card()?.querySelector('.chat-file-icon')?.textContent, card()?.querySelector('.composer-file-name')?.textContent,
  card()?.querySelector('.composer-file-size')?.textContent?.trim()];

describe('ComposerFileChip', () => {
  it('draws a file as a card: its kind, its name, and its size or what is happening to it', () => {
    const onRemove = vi.fn();
    const draw = (uploading: boolean, size?: string) => act(() => root.render(
      <ComposerFileChip name="build-logs.zip" mime="application/zip" size={size} uploading={uploading} onRemove={onRemove} />));
    draw(true, '4.0 MB');
    expect(parts()).toEqual(['ZIP', 'build-logs.zip', 'Uploading…']);
    draw(false, '4.0 MB');
    expect(parts()).toEqual(['ZIP', 'build-logs.zip', '4.0 MB']);
    // Handed back out of a sent message, no size is known.
    draw(false);
    expect(parts()).toEqual(['ZIP', 'build-logs.zip', 'Archive']);
    act(() => host.querySelector<HTMLButtonElement>('[aria-label="Remove file"]')!.click());
    expect(onRemove).toHaveBeenCalledOnce();
  });

  it('draws a video as a tile once a frame of it is decoded, and as a card until then', () => {
    let probe: HTMLVideoElement | undefined;
    const create = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string, options?: ElementCreationOptions) => {
      const made = create(tag, options);
      if (tag === 'video' && !probe) probe = made as HTMLVideoElement;
      return made;
    }) as typeof document.createElement);
    const file = new File(['x'], 'clip.mp4', { type: 'video/mp4' });
    act(() => root.render(<ComposerFileChip file={file} name="clip.mp4" mime="video/mp4" size="1 B" uploading={false} onRemove={vi.fn()} />));
    expect(card()).not.toBeNull();
    Object.defineProperty(probe!, 'videoWidth', { value: 320 });
    act(() => { probe!.dispatchEvent(new Event('loadeddata')); });
    expect(card()).toBeNull();
    expect(host.querySelector('.composer-attach video')?.getAttribute('src')).toBe('blob:clip#t=0.001');
    expect(host.querySelector('[aria-label="Remove video"]')).not.toBeNull();
    act(() => host.querySelector<HTMLButtonElement>('[aria-label="Play clip.mp4"]')!.click());
    expect(document.querySelector('.composer-video-player')?.getAttribute('src')).toBe('blob:clip');
    act(() => root.render(<></>));
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:clip');
  });
});
