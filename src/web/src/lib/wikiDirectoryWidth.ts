import { useState, type MouseEvent as ReactMouseEvent } from 'react';

/** The directory column's width: dragged like the app sidebar's, in the app sidebar's range. */
export const WIKI_DIRECTORY_WIDTH = { initial: 248, min: 200, max: 480, mainMin: 560 } as const;

const WIDTH_KEY = 'orbit:wiki-directory-width';

/**
 * Where a drag can take the column: the sidebar's range, and never so wide that the page beside it drops under
 * `mainMin` (the docked chat already takes its share of the window). Measured when the drag starts. A page already
 * narrower than that holds the column where it is: a drag outwards never narrows it.
 */
export function wikiDirectoryMax(start: number, mainWidth: number): number {
  const { min, max, mainMin } = WIKI_DIRECTORY_WIDTH;
  return Math.max(min, Math.min(max, Math.max(start, Math.floor(start + mainWidth - mainMin))));
}

export const clampWikiDirectoryWidth = (width: number, max: number = WIKI_DIRECTORY_WIDTH.max): number =>
  Math.min(max, Math.max(WIKI_DIRECTORY_WIDTH.min, Math.round(width)));

/** The width dragged to in this browser under `key`, clamped; null when none was. */
export function readStoredColumnWidth(key: string): number | null {
  try {
    const stored = Number(localStorage.getItem(key));
    if (stored > 0 && Number.isFinite(stored)) return clampWikiDirectoryWidth(stored);
  } catch {
    // Storage unavailable: the default width.
  }
  return null;
}

export function readWikiDirectoryWidth(): number {
  return readStoredColumnWidth(WIDTH_KEY) ?? WIKI_DIRECTORY_WIDTH.initial;
}

/**
 * A column whose border drags its width, in the range above: the width dragged to (null until the first drag, so
 * the stylesheet's default holds) and the mouse-down for the handle, which sits inside the column. `page` and `main`
 * select, from the handle, the page and the content beside the column that must keep `mainMin`. The width is kept
 * in this browser under `key` on release.
 */
export function useColumnWidth(
  key: string,
  page: string,
  main: string,
): [number | null, (event: ReactMouseEvent<HTMLElement>) => void] {
  const [width, setWidth] = useState(() => readStoredColumnWidth(key));
  const startResize = (event: ReactMouseEvent<HTMLElement>) => {
    event.preventDefault();
    const startX = event.clientX;
    const start = width ?? event.currentTarget.parentElement?.getBoundingClientRect().width ?? WIKI_DIRECTORY_WIDTH.initial;
    const mainEl = event.currentTarget.closest(page)?.querySelector(main);
    const max = wikiDirectoryMax(start, mainEl?.getBoundingClientRect().width ?? Infinity);
    let next = start;
    const onMove = (ev: MouseEvent) => {
      next = clampWikiDirectoryWidth(start + ev.clientX - startX, max);
      setWidth(next);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      try {
        localStorage.setItem(key, String(next));
      } catch {
        // Storage unavailable: the width lasts this page.
      }
    };
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };
  return [width, startResize];
}

/** The wiki directory column's width and the mouse-down for its border's handle. */
export function useWikiDirectoryWidth(): [number, (event: ReactMouseEvent<HTMLElement>) => void] {
  const [width, startResize] = useColumnWidth(WIDTH_KEY, '.wk-page', '.wk-main');
  return [width ?? WIKI_DIRECTORY_WIDTH.initial, startResize];
}
