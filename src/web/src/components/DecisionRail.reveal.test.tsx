// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REVIEW_CARD_REVEALED, revealCard } from './DecisionRail';

/**
 * A press on the pinned strip scrolls the conversation by code, not by the reader's hand. Two things
 * used to leave it short of the card in a live conversation: the transcript still read as pinned to
 * its tail and pulled the view back down, and rows growing above the card moved it during the smooth
 * scroll. These pin the two fixes.
 */
const scrolls: Array<{ el: Element; opts: ScrollIntoViewOptions | undefined }> = [];
let frames: FrameRequestCallback[] = [];

/** Run queued animation frames, `n` at a time over the queue as it refills. */
function runFrames(n: number): void {
  for (let i = 0; i < n; i += 1) {
    const now = frames;
    frames = [];
    for (const cb of now) cb(0);
  }
}

beforeEach(() => {
  (Element.prototype as unknown as { scrollIntoView: (o?: ScrollIntoViewOptions) => void }).scrollIntoView = function (
    this: Element,
    opts?: ScrollIntoViewOptions,
  ): void {
    scrolls.push({ el: this, opts });
  };
  (Element.prototype as unknown as { animate: () => unknown }).animate = () => ({ pause() {}, play() {} });
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    frames.push(cb);
    return frames.length;
  });
});

afterEach(() => {
  scrolls.length = 0;
  frames = [];
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

function cardInScroller(): { scroller: HTMLElement; card: HTMLElement } {
  const scroller = document.createElement('div');
  const card = document.createElement('section');
  scroller.appendChild(card);
  // Laid out, as a card on screen is: jsdom gives every element an empty box.
  card.getBoundingClientRect = () => ({ top: 0, bottom: 120, left: 0, right: 300, height: 120, width: 300, x: 0, y: 0, toJSON() {} });
  document.body.appendChild(scroller);
  return { scroller, card };
}

describe('a press on the strip arrives at its card', () => {
  it('tells the transcript to stop following its tail for a card without a preview too', () => {
    const { scroller, card } = cardInScroller();
    const heard = vi.fn();
    scroller.addEventListener(REVIEW_CARD_REVEALED, heard);
    revealCard(card);
    expect(heard).toHaveBeenCalledTimes(1);
    expect(scrolls[0]).toEqual({ el: card, opts: { block: 'center', behavior: 'smooth' } });
  });

  it('puts the card in place once more where the scroll comes to rest', () => {
    const { card } = cardInScroller();
    revealCard(card);
    runFrames(40);
    expect(scrolls.map((s) => s.opts)).toEqual([
      { block: 'center', behavior: 'smooth' },
      { block: 'center', behavior: 'instant' },
    ]);
  });

  it('leaves the page alone once the reader has taken it', () => {
    const { card } = cardInScroller();
    revealCard(card);
    window.dispatchEvent(new Event('wheel'));
    runFrames(40);
    expect(scrolls).toHaveLength(1);
  });
});
