import { usePanelWidth } from './usePanelWidth';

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

export function useColumnWidth(key: string, page: string, main: string) {
  const measure = (handle: HTMLDivElement | null) => {
    const column = handle?.parentElement;
    if (!column) return undefined;
    // The Wiki directory extends into the page padding with a negative margin.
    // Its grid track, which the saved width controls, occupies the margin box.
    const style = getComputedStyle(column);
    return column.getBoundingClientRect().width + (parseFloat(style.marginLeft) || 0) + (parseFloat(style.marginRight) || 0);
  };
  return usePanelWidth({
    key, ...WIKI_DIRECTORY_WIDTH, edge: 'right', measure,
    keepBeside: handle => {
      const columnWidth = measure(handle);
      const mainWidth = handle?.closest(page)?.querySelector(main)?.getBoundingClientRect().width;
      return columnWidth && mainWidth ? wikiDirectoryMax(columnWidth, mainWidth) : WIKI_DIRECTORY_WIDTH.max;
    },
  });
}

export function useWikiDirectoryWidth() {
  return useColumnWidth(WIDTH_KEY, '.wk-page', '.wk-main');
}
