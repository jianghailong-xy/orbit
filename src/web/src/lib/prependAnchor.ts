import { elementForSeq } from './transcriptDeepLink';

/**
 * Scroll anchor captured right before `loadOlder` prepends older history above the viewport.
 *
 * Anchoring on the first visible message node's `getBoundingClientRect().top` rather than
 * `el.scrollHeight - prevHeight` holds the reader's exact message steady even when paging near
 * `{head}` simultaneously reveals head records, removes tail fallback blockers, or folds boundary
 * items (all of which change `scrollHeight` outside what moved above the reader).
 */
export type PrependAnchor = {
  prevHeight: number;
  prevTop: number;
  toTop: boolean;
  /** First visible top-level `[data-seq]` message node at capture time, if measurable. */
  node: HTMLElement | null;
  /** Event sequence of `node`, used to re-locate it via `elementForSeq` if React remounted or folded it. */
  seq: number | null;
  /** `node.getBoundingClientRect().top - scroller.getBoundingClientRect().top` before prepend. */
  offsetFromViewTop: number | null;
};

/**
 * Find the first visible top-level message node inside `el` and record its viewport-relative top
 * offset so `restorePrependAnchor` can hold it at the exact same pixel after older rows prepend.
 */
export function capturePrependAnchor(el: HTMLElement, toTop: boolean): PrependAnchor {
  const viewTop = el.getBoundingClientRect().top;
  let anchorNode: HTMLElement | null = null;
  let anchorSeq: number | null = null;
  let offsetFromViewTop: number | null = null;

  for (const candidate of el.querySelectorAll<HTMLElement>('[data-seq]')) {
    if (candidate.closest('.chat-subagent')) continue;
    const rect = candidate.getBoundingClientRect();
    if (rect.height <= 0) continue;
    if (rect.bottom > viewTop + 1) {
      anchorNode = candidate;
      const parsed = Number(candidate.dataset.seq);
      anchorSeq = Number.isFinite(parsed) ? parsed : null;
      offsetFromViewTop = rect.top - viewTop;
      break;
    }
  }

  return {
    prevHeight: el.scrollHeight,
    prevTop: el.scrollTop,
    toTop,
    node: anchorNode,
    seq: anchorSeq,
    offsetFromViewTop,
  };
}

/**
 * Restore scroll position after a prepend commit so the anchored message node stays at the exact
 * visual offset it occupied before older history loaded above it.
 */
export function restorePrependAnchor(el: HTMLElement, anchor: PrependAnchor): void {
  if (anchor.toTop) {
    el.scrollTop = 0;
    return;
  }

  const target = anchor.node && el.contains(anchor.node)
    ? anchor.node
    : (anchor.seq !== null ? elementForSeq(el, anchor.seq) : null);

  if (target && !target.closest('.chat-subagent') && anchor.offsetFromViewTop !== null) {
    const currentOffset = target.getBoundingClientRect().top - el.getBoundingClientRect().top;
    const delta = currentOffset - anchor.offsetFromViewTop;
    if (Number.isFinite(delta) && delta !== 0) {
      el.scrollTop = Math.max(0, el.scrollTop + delta);
    }
    return;
  }

  // Fallback when no measurable `[data-seq]` message node was available (e.g. empty or unlaid-out view).
  el.scrollTop = el.scrollHeight - anchor.prevHeight + anchor.prevTop;
}
