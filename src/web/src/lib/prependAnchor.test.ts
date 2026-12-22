// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { capturePrependAnchor, restorePrependAnchor } from './prependAnchor';

function mockRect(top: number, height: number): DOMRect {
  return {
    top,
    bottom: top + height,
    height,
    left: 0,
    right: 400,
    width: 400,
    x: 0,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

describe('prependAnchor', () => {
  it('anchors on the first visible message node top rather than scrollHeight delta', () => {
    const scroller = document.createElement('div');
    const above = document.createElement('div');
    above.dataset.seq = '100';
    const visible = document.createElement('div');
    visible.dataset.seq = '101';
    const below = document.createElement('div');
    below.dataset.seq = '102';
    scroller.append(above, visible, below);

    let scrollTop = 200;
    let scrollHeight = 2000;
    Object.defineProperty(scroller, 'scrollTop', {
      get: () => scrollTop,
      set: (v: number) => { scrollTop = v; },
      configurable: true,
    });
    Object.defineProperty(scroller, 'scrollHeight', {
      get: () => scrollHeight,
      configurable: true,
    });
    scroller.getBoundingClientRect = () => mockRect(100, 600);
    // `above` is scrolled completely above viewTop (bottom = 90 <= 101).
    above.getBoundingClientRect = () => mockRect(10, 80);
    // `visible` starts 24px below viewTop (top = 124, bottom = 224).
    visible.getBoundingClientRect = () => mockRect(124, 100);
    below.getBoundingClientRect = () => mockRect(224, 100);

    const anchor = capturePrependAnchor(scroller, false);
    expect(anchor.node).toBe(visible);
    expect(anchor.seq).toBe(101);
    expect(anchor.offsetFromViewTop).toBe(24);

    // Prepend inserts 1500px above `visible`, while tail blockers shrinking below remove 600px.
    // Net scrollHeight delta is only +900px, but `visible` actually moved down +1500px.
    scrollHeight = 2900;
    visible.getBoundingClientRect = () => mockRect(124 + 1500, 100);

    restorePrependAnchor(scroller, anchor);
    // Old formula (scrollHeight - prevHeight + prevTop) would have produced 1100 (a 600px jump!).
    // Node-anchored restoration moves scrollTop by the exact +1500px `visible` shifted.
    expect(scrollTop).toBe(1700);
  });

  it('skips zero-height nodes and nested .chat-subagent nodes', () => {
    const scroller = document.createElement('div');
    const zeroHeight = document.createElement('div');
    zeroHeight.dataset.seq = '10';
    const subagentWrap = document.createElement('div');
    subagentWrap.className = 'chat-subagent';
    const subagentMsg = document.createElement('div');
    subagentMsg.dataset.seq = '11';
    subagentWrap.append(subagentMsg);
    const topLevel = document.createElement('div');
    topLevel.dataset.seq = '12';
    scroller.append(zeroHeight, subagentWrap, topLevel);

    scroller.getBoundingClientRect = () => mockRect(50, 500);
    zeroHeight.getBoundingClientRect = () => mockRect(60, 0);
    subagentMsg.getBoundingClientRect = () => mockRect(60, 80);
    topLevel.getBoundingClientRect = () => mockRect(150, 80);

    const anchor = capturePrependAnchor(scroller, false);
    expect(anchor.node).toBe(topLevel);
    expect(anchor.seq).toBe(12);
    expect(anchor.offsetFromViewTop).toBe(100);
  });

  it('re-locates a remounted or boundary-folded node via elementForSeq', () => {
    const scroller = document.createElement('div');
    const original = document.createElement('div');
    original.dataset.seq = '200';
    scroller.append(original);

    let scrollTop = 40;
    Object.defineProperty(scroller, 'scrollTop', {
      get: () => scrollTop,
      set: (v: number) => { scrollTop = v; },
      configurable: true,
    });
    scroller.getBoundingClientRect = () => mockRect(80, 600);
    // Partially scrolled past top edge (top = 50, bottom = 130 > 81).
    original.getBoundingClientRect = () => mockRect(50, 80);

    const anchor = capturePrependAnchor(scroller, false);
    expect(anchor.offsetFromViewTop).toBe(-30);

    // Prepend folds seq 200 into an enclosing group starting at seq 195.
    scroller.removeChild(original);
    const folded = document.createElement('div');
    folded.dataset.seq = '195';
    folded.getBoundingClientRect = () => mockRect(50 + 820, 120);
    scroller.append(folded);

    restorePrependAnchor(scroller, anchor);
    expect(scrollTop).toBe(860);
  });

  it('scrolls to 0 when toTop is set (Jump to the beginning)', () => {
    const scroller = document.createElement('div');
    const msg = document.createElement('div');
    msg.dataset.seq = '50';
    scroller.append(msg);

    let scrollTop = 300;
    Object.defineProperty(scroller, 'scrollTop', {
      get: () => scrollTop,
      set: (v: number) => { scrollTop = v; },
      configurable: true,
    });
    scroller.getBoundingClientRect = () => mockRect(0, 500);
    msg.getBoundingClientRect = () => mockRect(40, 80);

    const anchor = capturePrependAnchor(scroller, true);
    restorePrependAnchor(scroller, anchor);
    expect(scrollTop).toBe(0);
  });

  it('falls back to scrollHeight delta when no measurable [data-seq] node exists', () => {
    const scroller = document.createElement('div');
    let scrollTop = 50;
    let scrollHeight = 1000;
    Object.defineProperty(scroller, 'scrollTop', {
      get: () => scrollTop,
      set: (v: number) => { scrollTop = v; },
      configurable: true,
    });
    Object.defineProperty(scroller, 'scrollHeight', {
      get: () => scrollHeight,
      configurable: true,
    });
    scroller.getBoundingClientRect = () => mockRect(0, 500);

    const anchor = capturePrependAnchor(scroller, false);
    expect(anchor.node).toBeNull();

    scrollHeight = 1600;
    restorePrependAnchor(scroller, anchor);
    expect(scrollTop).toBe(650);
  });

  it('is wired into WorkspaceView beforePrepend and prepend layout effect', () => {
    const src = readFileSync(resolve(__dirname, '../components/WorkspaceView.tsx'), 'utf8');
    expect(src).toContain('prependAnchorRef.current = capturePrependAnchor(el, jumpingToStartRef.current);');
    expect(src).toContain('restorePrependAnchor(el, anchor);');
  });
});
