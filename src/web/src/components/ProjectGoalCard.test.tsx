// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectGoalCard } from './ProjectGoalCard';
import { AttachmentFolderContext, AttachmentResolverContext } from './Transcript';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
});

async function flush() {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

describe('ProjectGoalCard attachment and drive links', () => {
  it('resolves orbit-attachment images and renders HTML/file chips instead of stripping them', async () => {
    const resolve = vi.fn(async (id: string) => `blob:resolved/${id}`);
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const goal = [
      'Overview diagram: ![Architecture diagram](orbit-attachment:img-123)',
      'Interactive HTML: [modeling-chain.html](orbit-attachment:html-456)',
      'Spec PDF: [spec.pdf](orbit-attachment:pdf-789)',
      'Archive: [bundle.zip](orbit-attachment:zip-999)',
    ].join('\n');

    await act(async () => {
      root.render(
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <AttachmentResolverContext.Provider value={resolve}>
              <AttachmentFolderContext.Provider value={null}>
                <ProjectGoalCard goal={goal} />
              </AttachmentFolderContext.Provider>
            </AttachmentResolverContext.Provider>
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });
    await flush();

    expect(resolve).toHaveBeenCalledWith('img-123');
    const img = container.querySelector<HTMLImageElement>('img.md-image');
    expect(img).not.toBeNull();
    expect(img?.getAttribute('src')).toBe('blob:resolved/img-123');
    expect(img?.getAttribute('alt')).toBe('Architecture diagram');

    const htmlBtn = container.querySelector<HTMLButtonElement>('button.chat-file[aria-label="Preview modeling-chain.html"]');
    expect(htmlBtn).not.toBeNull();
    expect(htmlBtn?.textContent).toContain('modeling-chain.html');

    const pdfBtn = container.querySelector<HTMLButtonElement>('button.chat-file[aria-label="Preview spec.pdf"]');
    expect(pdfBtn).not.toBeNull();
    expect(pdfBtn?.textContent).toContain('spec.pdf');

    const zipBtn = container.querySelector<HTMLButtonElement>('button.chat-file[aria-label="Download bundle.zip"]');
    expect(zipBtn).not.toBeNull();
    expect(zipBtn?.textContent).toContain('bundle.zip');

    // No stripped anchor with an empty href.
    expect(container.querySelectorAll('a[href=""]')).toHaveLength(0);
  });
});
