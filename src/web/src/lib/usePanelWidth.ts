import { useEffect, useRef, useState, type HTMLAttributes, type PointerEvent } from 'react';

interface PanelWidthOptions {
  key: string;
  initial: number;
  min: number;
  max: number;
  /** The edge of the panel that carries the handle. */
  edge: 'left' | 'right';
  /** Maximum width available after allowing room for the adjacent content. */
  keepBeside?: () => number;
  /** Rendered width when CSS supplies a responsive default. */
  measure?: () => number | undefined;
}

export function usePanelWidth({ key, initial, min, max, edge, keepBeside, measure }: PanelWidthOptions) {
  const limit = () => Math.max(min, Math.min(max, keepBeside?.() ?? max));
  const clamp = (value: number, ceiling: number) => Math.max(min, Math.min(ceiling, Math.round(value)));
  const [custom, setCustom] = useState<number | null>(() => {
    try {
      const raw = localStorage.getItem(key);
      return raw?.trim() && Number.isFinite(Number(raw)) ? clamp(Number(raw), limit()) : null;
    } catch {
      return null;
    }
  });
  const [resizing, setResizing] = useState(false);
  const drag = useRef<{ id: number; x: number; width: number; max: number; previous: number | null } | null>(null);
  const width = clamp(custom ?? initial, max);
  const sign = edge === 'right' ? 1 : -1;

  useEffect(() => {
    if (!resizing) return;
    const { style } = document.body;
    const { cursor, userSelect } = style;
    style.cursor = 'col-resize';
    style.userSelect = 'none';
    return () => { style.cursor = cursor; style.userSelect = userSelect; };
  }, [resizing]);

  function save(next: number) {
    setCustom(next);
    try { localStorage.setItem(key, String(next)); } catch { /* Keep the in-memory width. */ }
  }
  function move(event: PointerEvent<HTMLDivElement>, done: boolean) {
    const start = drag.current;
    if (!start || event.pointerId !== start.id) return;
    const next = clamp(start.width + sign * (event.clientX - start.x), start.max);
    if (done) {
      drag.current = null;
      setResizing(false);
      event.currentTarget.releasePointerCapture?.(event.pointerId);
      save(next);
    } else {
      setCustom(next);
    }
  }
  function cancel(event: PointerEvent<HTMLDivElement>) {
    const start = drag.current;
    if (!start || event.pointerId !== start.id) return;
    setCustom(start.previous);
    drag.current = null;
    setResizing(false);
  }
  const handleProps: HTMLAttributes<HTMLDivElement> = {
    role: 'separator', tabIndex: 0, 'aria-orientation': 'vertical',
    'aria-valuemin': min, 'aria-valuemax': drag.current?.max ?? limit(), 'aria-valuenow': width,
    onPointerDown(event) {
      if (event.button !== 0 || drag.current) return;
      event.currentTarget.setPointerCapture?.(event.pointerId);
      drag.current = { id: event.pointerId, x: event.clientX, width: measure?.() || width, max: limit(), previous: custom };
      setResizing(true);
    },
    onPointerMove: event => move(event, false),
    onPointerUp: event => move(event, true),
    onPointerCancel: cancel,
    onLostPointerCapture: cancel,
    onKeyDown(event) {
      if (drag.current || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
      event.preventDefault();
      event.stopPropagation();
      const delta = (event.key === 'ArrowRight' ? 1 : -1) * (event.shiftKey ? 40 : 8);
      save(clamp((measure?.() || width) + sign * delta, limit()));
    },
  };
  return { width, customized: custom !== null, resizing, handleProps };
}
