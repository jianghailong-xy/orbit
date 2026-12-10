// @vitest-environment jsdom
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cardSide } from './components/DecisionRail';

const cssPath = [resolve(process.cwd(), 'src/index.css'), resolve(process.cwd(), 'src/web/src/index.css')]
  .find((p) => existsSync(p));
if (!cssPath) throw new Error(`index.css not found from ${process.cwd()}`);
const css = readFileSync(cssPath, 'utf8');

const glassAnchor = css.indexOf('.workspace-header:has(+ .workspace-scroll-wrap)::before');
const desktopStart = css.lastIndexOf('@media (min-width: 961px) {', glassAnchor);
const desktopEnd = css.indexOf('\n@media (min-width: 961px) and (hover: hover)', desktopStart);
const desktopBlock = css.slice(desktopStart, desktopEnd);

function rect(top: number, height: number, width = 600): DOMRect {
  return {
    x: 0,
    y: top,
    top,
    left: 0,
    width,
    height,
    right: width,
    bottom: top + height,
    toJSON: () => ({}),
  };
}

describe('wide session frosted glass header', () => {
  it('applies a blurred, high-opacity frosted glass layer with a soft fade below on desktop', () => {
    expect(desktopStart).toBeGreaterThan(-1);
    expect(desktopEnd).toBeGreaterThan(desktopStart);
    expect(desktopBlock).toContain('.workspace-header:has(+ .workspace-scroll-wrap) {');
    expect(desktopBlock).toContain('z-index: 3;');
    expect(desktopBlock).toContain('.workspace-header:has(+ .workspace-scroll-wrap)::before {');
    expect(desktopBlock).toContain('-webkit-backdrop-filter: blur(16px) saturate(160%);');
    expect(desktopBlock).toContain('backdrop-filter: blur(16px) saturate(160%);');
    expect(desktopBlock).toContain('color-mix(in srgb, var(--bg-base)');
    expect(desktopBlock).toContain('mask-image: linear-gradient(to bottom, #000 calc(100% - var(--session-header-glass-fade)), transparent);');
    expect(desktopBlock).toContain('pointer-events: none;');
  });

  it('falls back to an opaque fade when backdrop-filter is unsupported', () => {
    expect(desktopBlock).toContain('@supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px)))');
    expect(desktopBlock).toContain('var(--bg-base) calc(100% - var(--session-header-glass-fade))');
  });

  it('overlaps only an adjacent scroll wrap, keeps scroll-padding-top, scrollbar track, and find-bar clear', () => {
    expect(desktopBlock).toContain('.workspace-header + .workspace-scroll-wrap {');
    expect(desktopBlock).toContain('margin-top: calc(-1 * var(--session-header-glass-h));');
    expect(desktopBlock).toContain('scroll-padding-top: var(--session-header-glass-h);');
    expect(desktopBlock).toContain('.workspace-header + .workspace-scroll-wrap > .workspace-sessions::-webkit-scrollbar-track {');
    expect(desktopBlock).toContain('.workspace-header + .workspace-scroll-wrap > .find-bar {');
    expect(desktopBlock).toContain('top: calc(var(--session-header-glass-h) + 12px);');
  });

  it('clips the edge-to-edge frosted glass surface to the rounded panel corners', () => {
    const panelStart = css.indexOf('.app-shell .workspace-split > .workspace-view {');
    const panelRule = css.slice(panelStart, css.indexOf('}', panelStart) + 1);
    expect(panelRule).toContain('overflow: clip;');
  });
});

describe('cardSide with frosted header scroll-padding-top', () => {
  it('treats a card hidden behind the frosted header inset as above the viewport', () => {
    const scroller = document.createElement('div');
    scroller.className = 'workspace-sessions';
    const card = document.createElement('div');
    scroller.appendChild(card);
    document.body.appendChild(scroller);
    try {
      scroller.getBoundingClientRect = () => rect(0, 500);
      card.getBoundingClientRect = () => rect(10, 60, 560);

      // Without scroll-padding-top, 60px of the card is inside [0, 500] -> 'here'.
      expect(cardSide(card)).toBe('here');

      // With a 50px frosted header inset, only 20px shows below y=50 (< 30px half-height) -> 'above'.
      scroller.style.scrollPaddingTop = '50px';
      expect(cardSide(card)).toBe('above');
    } finally {
      scroller.remove();
    }
  });
});
