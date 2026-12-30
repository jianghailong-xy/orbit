import { useEffect, useLayoutEffect, useRef, useState } from 'react';

/** A pause this long between wheel events ends a gesture: the browser never says one ended. */
const GESTURE_GAP_MS = 180;
/** Upward travel, starting at the top, that brings a day; a finger's, let go. */
const COMMIT_PX = 60;
const TOUCH_COMMIT_PX = 72;
/** What a wheel event that opens a gesture counts for at least: a Mac mouse's slow click is 4px, a tap of intent. */
const CLICK_PX = 20;
/** Lone clicks add up over this long, and the hint stays this long after a pull that fell short. */
const LINGER_MS = 1500;
/** After a reveal nothing reveals for this long; then a delta that grew this much is a new swipe, not momentum. */
const REARM_MS = 350;
const REARM_RISE = 2;
const REARM_MIN_PX = 12;
const REVEAL_MS = 260;
const SPRING_MS = 160;
/** How far the list gives under a pull. */
const PEEK_MAX_PX = 24;
/** A day that leaves this much of the pane to what was there comes in whole; a taller one shows its end. */
const FIT_MARGIN_PX = 64;
const TALL_SHARE = 0.7;
/** The pointer this near the list's top draws the hint. */
const HOVER_BAND_PX = 48;

interface Gesture { at: number; events: number; fromTop: boolean; pull: number; spentAt: number | null; floor: number }

/** What scrolls the list: its own pane, or on a narrow window, where the pane is as tall as its content, the page. */
function scrollerOf(pane: HTMLElement): HTMLElement {
  for (let el: HTMLElement | null = pane; el; el = el.parentElement) {
    if (el.scrollHeight > el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY)) return el;
  }
  const page = document.scrollingElement as HTMLElement | null;
  return page && page.scrollHeight > page.clientHeight ? page : pane;
}
const topOf = (el: Element) => (el === document.scrollingElement ? 0 : el.getBoundingClientRect().top);

/**
 * The pull that brings the days above Today into the Scheduled list, one a gesture (docs/scheduled-tasks-design.md
 * §9.2). An upward wheel, swipe or drag that starts with the list at its top asks for a day, once however long it runs;
 * a flick that arrives at the top asks for none. `ask` says whether a day came or is on its way.
 *
 * `pane` scrolls, `slide` is all of its content and `now` the part from today on. The hint is drawn by the pane's
 * `data-hint`, written here and not by React: it follows the pointer, and the page is large.
 */
export function usePastPull({ shown, ask, onFold }: { shown: number; ask: () => boolean; onFold: () => void }) {
  const pane = useRef<HTMLDivElement>(null);
  const slide = useRef<HTMLDivElement>(null);
  const past = useRef<HTMLDivElement>(null);
  const now = useRef<HTMLDivElement>(null);
  const [away, setAway] = useState(false);
  const latest = useRef({ ask, shown });
  latest.current = { ask, shown };
  const revealedAt = useRef(-Infinity);
  const sliding = useRef<Animation | null>(null);

  const measureAway = () => {
    if (!pane.current || !now.current) return;
    const view = scrollerOf(pane.current);
    setAway(latest.current.shown > 0 && now.current.getBoundingClientRect().top - topOf(view) > view.clientHeight / 2);
  };
  const slideFrom = (px: number) => {
    sliding.current?.cancel();
    if (!px) return;
    sliding.current = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      ? slide.current?.animate?.([{ opacity: 0.4 }, { opacity: 1 }], { duration: 120 }) ?? null
      : slide.current?.animate?.([{ transform: `translateY(${px}px)` }, { transform: 'none' }], { duration: REVEAL_MS, easing: 'cubic-bezier(.2,.8,.2,1)' }) ?? null;
  };

  const drawn = useRef(0);
  const foldedFrom = useRef<number | null>(null);
  useLayoutEffect(() => {
    const before = drawn.current;
    drawn.current = shown;
    if (!pane.current || !now.current) return;
    if (shown > before) {
      // The day comes in from above and what was there moves down by its height; the rest of a tall one is a scroll up.
      const view = scrollerOf(pane.current);
      const grew = (past.current?.firstElementChild as HTMLElement | null)?.offsetHeight ?? 0;
      const travel = grew <= view.clientHeight - FIT_MARGIN_PX ? grew : Math.round(view.clientHeight * TALL_SHARE);
      view.scrollTop += grew - travel;
      revealedAt.current = performance.now();
      slideFrom(-travel);
    } else if (shown < before) {
      const view = scrollerOf(pane.current);
      view.scrollTop = 0;
      if (foldedFrom.current !== null) {
        slideFrom(Math.max(0, Math.min(foldedFrom.current - now.current.getBoundingClientRect().top, view.clientHeight)));
      }
    }
    foldedFrom.current = null;
    measureAway();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown]);

  /** Back to Today: the earlier days go, and Today is where it started. */
  const fold = () => {
    foldedFrom.current = now.current?.getBoundingClientRect().top ?? null;
    onFold();
  };

  useEffect(() => {
    const el = pane.current;
    if (!el) return undefined;
    const atTop = () => scrollerOf(el).scrollTop <= 0;
    let gesture: Gesture | null = null;
    let gestureTimer = 0;
    let hintTimer = 0;
    let hovering = false;
    const hint = (on: boolean) => { if (on) el.dataset.hint = ''; else delete el.dataset.hint; };
    const linger = () => {
      window.clearTimeout(hintTimer);
      hintTimer = window.setTimeout(() => hint(hovering), LINGER_MS);
    };
    const give = (px: number) => {
      if (slide.current) slide.current.style.transform = px ? `translateY(${Math.min(PEEK_MAX_PX, px * 0.4)}px)` : '';
      if (px) { hint(true); linger(); }
    };
    const springBack = () => {
      const from = slide.current?.style.transform;
      give(0);
      if (from && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
        slide.current?.animate?.([{ transform: from }, { transform: 'none' }], { duration: SPRING_MS, easing: 'ease-out' });
      }
    };
    const commit = () => {
      if (latest.current.ask()) give(0);
      else springBack();
    };

    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
      const dy = event.deltaY * (event.deltaMode === 1 ? 20 : event.deltaMode === 2 ? el.clientHeight : 1);
      const at = event.timeStamp;
      const starts = !gesture || at - gesture.at > GESTURE_GAP_MS;
      if (starts) {
        // Slow clicks of a wheel are gestures of one event each: together they are one pull.
        const lone = gesture && gesture.events === 1 && gesture.fromTop && gesture.spentAt === null && at - gesture.at < LINGER_MS;
        gesture = { at, events: 0, fromTop: atTop(), pull: lone ? gesture!.pull : 0, spentAt: null, floor: Infinity };
      }
      let g = gesture!;
      g.at = at;
      g.events += 1;
      window.clearTimeout(gestureTimer);
      gestureTimer = window.setTimeout(() => { if (slide.current?.style.transform) springBack(); }, GESTURE_GAP_MS);
      if (dy >= 0) {
        // Turned back down: the pull is let go, and this gesture brings nothing more.
        if (dy > 0 && g.fromTop) { g.fromTop = false; g.pull = 0; springBack(); }
        return;
      }
      if (!g.fromTop || !atTop()) return;
      event.preventDefault();
      const size = -dy;
      if (g.spentAt !== null) {
        const fresh = at - g.spentAt >= REARM_MS && size >= REARM_MIN_PX && size >= REARM_RISE * g.floor;
        g.floor = Math.min(g.floor, size);
        if (!fresh) return;
        g = gesture = { at, events: 1, fromTop: true, pull: 0, spentAt: null, floor: Infinity };
      }
      if (performance.now() - revealedAt.current < REARM_MS) return;
      g.pull += starts ? Math.max(size, CLICK_PX) : size;
      if (g.pull < COMMIT_PX) { give(g.pull); return; }
      g.spentAt = at;
      g.floor = size;
      commit();
    };

    // A finger's release is a real end, so one drag is one day.
    let touch: { y: number; pull: number } | null = null;
    const onTouchStart = (event: TouchEvent) => {
      touch = event.touches.length === 1 && atTop() ? { y: event.touches[0]!.clientY, pull: 0 } : null;
    };
    const onTouchMove = (event: TouchEvent) => {
      if (!touch) return;
      const dy = event.touches[0]!.clientY - touch.y;
      if (dy <= 0 || !atTop()) {
        if (touch.pull) springBack();
        touch = dy < 0 ? null : { ...touch, pull: 0 };
        return;
      }
      if (event.cancelable) event.preventDefault();
      touch.pull = dy;
      give(dy);
    };
    const onTouchEnd = (event: TouchEvent) => {
      const pulled = touch?.pull ?? 0;
      touch = null;
      if (pulled >= TOUCH_COMMIT_PX && event.type === 'touchend') commit();
      else if (pulled) springBack();
    };

    const onPointer = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return;
      const near = event.type !== 'pointerleave' && atTop() && event.clientY - topOf(el) < HOVER_BAND_PX;
      if (near === hovering) return;
      hovering = near;
      hint(near);
    };

    // Not React's: its wheel and touch listeners are passive, and a pull has to keep the page from moving too.
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd);
    el.addEventListener('touchcancel', onTouchEnd);
    el.addEventListener('pointermove', onPointer);
    el.addEventListener('pointerleave', onPointer);
    // Capture hears whichever element scrolls.
    window.addEventListener('scroll', measureAway, { capture: true, passive: true });
    return () => {
      window.clearTimeout(gestureTimer);
      window.clearTimeout(hintTimer);
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
      el.removeEventListener('pointermove', onPointer);
      el.removeEventListener('pointerleave', onPointer);
      window.removeEventListener('scroll', measureAway, { capture: true });
    };
  }, []);

  const atTop = () => !pane.current || scrollerOf(pane.current).scrollTop <= 0;
  return { pane, slide, past, now, away, fold, atTop };
}
