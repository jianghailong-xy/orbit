import { useLayoutEffect, useState, type RefObject } from 'react';

/**
 * Whether a line clamp under `box` is hiding text right now — `box` itself, or each element under it
 * that `selector` names — measured after layout and again whenever the box changes size, which
 * opening or closing the clamp does too. A toggle for text that already shows in full would open
 * nothing, so the card draws More and "Read all" only while this says something is cut (or once
 * they are open). `content` re-measures when the words change without the box changing size.
 */
export function useClampHides(box: RefObject<HTMLElement | null>, selector: string | null, content: string): boolean {
  const [hides, setHides] = useState(false);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return undefined;
    const measure = () => {
      const texts = selector ? [...element.querySelectorAll<HTMLElement>(selector)] : [element];
      setHides(texts.some((text) => text.scrollHeight > text.clientHeight + 1));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [box, selector, content]);
  return hides;
}
