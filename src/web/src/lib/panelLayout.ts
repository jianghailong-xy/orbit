import { useLayoutEffect, useState, type RefObject } from 'react';

export const PANEL_BREAKPOINT = {
  chatSheetEnd: 640,
  helpDock: 768,
  scheduledColumn: 901,
  desktop: 961,
  chatDock: 1200,
  chatWide: 1440,
  taskDock: 1640,
  driveWithChat: 1760,
} as const;

type Row = RefObject<HTMLElement | null> | HTMLElement | null;
export type SideFit = 'docked' | 'over';

/** Several mutually exclusive slots can share one observed row width. */
export function useRowWidth(row: Row) {
  const [width, setWidth] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = row && 'current' in row ? row.current : row;
    if (!el) {
      setWidth(null);
      return;
    }
    const measure = () => setWidth(el.clientWidth || null);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [row]);
  return width;
}

function sideFit(available: number | null, width: number, keepMain: number): SideFit {
  return available !== null && available < width + keepMain ? 'over' : 'docked';
}

/** dockAt is a viewport floor. A narrower containing row can still force the panel over. */
export function useSideFit(row: Row | number, { width, keepMain, dockAt }: { width: number; keepMain: number; dockAt?: number }): SideFit {
  const measured = useRowWidth(typeof row === 'number' ? null : row);
  const available = typeof row === 'number' ? row : measured;
  const read = () => dockAt !== undefined && typeof window !== 'undefined' && window.innerWidth < dockAt;
  const [below, setBelow] = useState(read);
  useLayoutEffect(() => {
    const update = () => setBelow(read());
    update();
    if (dockAt === undefined) return;
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [dockAt]);
  return below ? 'over' : sideFit(available, width, keepMain);
}
