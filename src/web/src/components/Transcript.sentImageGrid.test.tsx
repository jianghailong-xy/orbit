// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AttachmentResolverContext, type RunEvent, Transcript } from './Transcript';

const CSS = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../index.css'), 'utf8');
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

async function drawImages(count: number): Promise<HTMLElement> {
  const attachments = Array.from({ length: count }, (_, i) => ({
    id: `att-${count}-${i + 1}`,
    mime: 'image/png',
    name: `shot-${i + 1}.png`,
  }));
  const events: RunEvent[] = [
    {
      seq: 1,
      type: 'user',
      turnId: `t-${count}`,
      ts: '2026-12-12T04:00:00.000Z',
      payload: { text: 'Check these screenshots.', attachments },
    },
  ];
  await act(async () => {
    root.render(
      <MemoryRouter>
        <AttachmentResolverContext.Provider value={async (id) => `blob:test/${id}`}>
          <Transcript events={events} />
        </AttachmentResolverContext.Provider>
      </MemoryRouter>,
    );
  });
  await act(async () => {});
  return container.querySelector<HTMLElement>('.chat-user > .chat-images')!;
}

describe('sent multi-image grid (web parity with iOS/Android SentImageGrid)', () => {
  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('keeps a single sent image fitted and applies 2-column vs 3-column grid classes for multi-image turns', async () => {
    const one = await drawImages(1);
    expect(one.className).toBe('chat-images');

    const two = await drawImages(2);
    expect(two.className).toBe('chat-images chat-images-grid chat-images-grid-2');

    const three = await drawImages(3);
    expect(three.className).toBe('chat-images chat-images-grid chat-images-grid-3');

    const four = await drawImages(4);
    expect(four.className).toBe('chat-images chat-images-grid chat-images-grid-2');

    const five = await drawImages(5);
    expect(five.className).toBe('chat-images chat-images-grid chat-images-grid-3');
  });

  it('right-aligns user-turn image rows, separates them from bubble text by 8px, and caps 2- and 3-column widths', () => {
    expect(CSS).toMatch(/\.chat-user\s*>\s*\.chat-images\s*\{[^}]*justify-content:\s*flex-end;/);
    expect(CSS).toMatch(/\.chat-user\s*>\s*\.chat-images:not\(:last-child\)\s*\{[^}]*margin-bottom:\s*8px;/);
    expect(CSS).toMatch(/\.chat-images-grid-2\s*\{[^}]*max-width:\s*calc\(var\(--sent-tile\)\s*\*\s*2\s*\+\s*6px\);/);
    expect(CSS).toMatch(/\.chat-images-grid-3\s*\{[^}]*max-width:\s*calc\(var\(--sent-tile\)\s*\*\s*3\s*\+\s*12px\);/);
    expect(CSS).toMatch(/\.chat-images-grid\s+\.chat-image\s*\{[^}]*object-fit:\s*cover;/);
  });
});
