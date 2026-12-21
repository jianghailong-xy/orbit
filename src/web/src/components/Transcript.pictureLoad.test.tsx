// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AttachmentImage, AttachmentResolverContext, TRANSCRIPT_MEDIA_SIZED } from './Transcript';

// A browser's off-page image, whose load the test decides: jsdom's never loads.
const probes: StandInImage[] = [];
class StandInImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  src = '';
  decode(): Promise<void> {
    return Promise.resolve();
  }
  constructor() {
    probes.push(this);
  }
}

let root: Root;
let host: HTMLDivElement;
let realImage: typeof window.Image;
const draw = async (): Promise<void> => {
  await act(async () => {
    root.render(
      <AttachmentResolverContext.Provider value={async (id) => `blob:test/${id}`}>
        <AttachmentImage id="att-1" />
      </AttachmentResolverContext.Provider>,
    );
  });
};

describe('a fetched picture', () => {
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    realImage = window.Image;
    (window as { Image: unknown }).Image = StandInImage;
    probes.length = 0;
    host = document.createElement('div');
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    window.Image = realImage;
  });

  it('is mounted only after its bytes have loaded, and says it took its size', async () => {
    let sized = 0;
    const onSized = (): void => { sized++; };
    window.addEventListener(TRANSCRIPT_MEDIA_SIZED, onSized);
    await draw();
    expect(probes.map((p) => p.src)).toEqual(['blob:test/att-1']);
    expect(host.querySelector('img')).toBeNull();
    expect(host.querySelector('.chat-image-loading')).not.toBeNull();
    await act(async () => probes[0].onload?.());
    expect(host.querySelector('img')?.getAttribute('src')).toBe('blob:test/att-1');
    expect(sized).toBe(1);
    window.removeEventListener(TRANSCRIPT_MEDIA_SIZED, onSized);
  });

  it('is mounted all the same when its bytes fail to load', async () => {
    await draw();
    await act(async () => probes[0].onerror?.());
    expect(host.querySelector('img')?.getAttribute('src')).toBe('blob:test/att-1');
  });
});
