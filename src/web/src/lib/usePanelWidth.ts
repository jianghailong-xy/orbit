import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type ComponentProps, type PointerEvent } from 'react';

interface PanelWidthOptions {
  key: string;
  initial: number;
  min: number;
  max: number;
  /** The edge of the panel that carries the handle. */
  edge: 'left' | 'right';
  /** Maximum width available after allowing room for the adjacent content. */
  keepBeside?: (handle: HTMLDivElement | null) => number;
  /** Rendered width when CSS supplies a responsive default. */
  measure?: (handle: HTMLDivElement | null) => number | undefined;
}

export function usePanelWidth({ key, initial, min, max, edge, keepBeside, measure }: PanelWidthOptions) {
  const [handle, setHandle] = useState<HTMLDivElement | null>(null);
  const limit = () => Math.max(min, Math.min(max, keepBeside?.(handle) ?? max));
  const clamp = (value: number, ceiling: number) => Math.max(min, Math.min(ceiling, Math.round(value)));
  const [custom, setCustom] = useState<number | null>(() => {
    try {
      const raw = localStorage.getItem(key);
      // Keep the preference so widening a cramped viewport can restore it.
      return raw?.trim() && Number.isFinite(Number(raw)) ? Number(raw) : null;
    } catch {
      return null;
    }
  });
  const [resizing, setResizing] = useState(false);
  const drag = useRef<{ id: number; x: number; width: number; max: number; previous: number | null } | null>(null);
  const [bounds, setBounds] = useState(() => ({ max: limit(), measured: 0 }));
  const measureBounds = useEffectEvent(() => {
    const next = { max: limit(), measured: measure?.(handle) || 0 };
    setBounds(prev => prev.max === next.max && prev.measured === next.measured ? prev : next);
  });
  const tracksLayout = !!measure || !!keepBeside;
  useLayoutEffect(() => {
    if (!handle || !tracksLayout) return;
    measureBounds();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measureBounds);
    // Handles can sit inside a column or between columns in a shared grid.
    for (const el of [handle.parentElement, handle.parentElement?.parentElement, handle.nextElementSibling, handle.previousElementSibling]) {
      if (el) observer.observe(el);
    }
    return () => observer.disconnect();
  }, [handle, tracksLayout, min, max]);

  const ceiling = Math.max(min, Math.min(max, drag.current?.max ?? (tracksLayout ? bounds.max : max)));
  const width = clamp(custom ?? initial, ceiling);
  const sign = edge === 'right' ? 1 : -1;
  const attach = useCallback((node: HTMLDivElement | null) => {
    setHandle(node);
    if (!node && drag.current) {
      setCustom(drag.current.previous);
      drag.current = null;
      setResizing(false);
    }
  }, []);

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
  const handleProps: ComponentProps<'div'> = {
    ref: attach,
    'aria-valuemin': min,
    'aria-valuemax': ceiling,
    'aria-valuenow': custom === null ? clamp(bounds.measured || width, ceiling) : width,
    onPointerDown(event) {
      if (event.button !== 0 || event.isPrimary === false || drag.current) return;
      event.currentTarget.setPointerCapture?.(event.pointerId);
      drag.current = { id: event.pointerId, x: event.clientX, width: measure?.(handle) || width, max: limit(), previous: custom };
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
      save(clamp((measure?.(handle) || width) + sign * delta, limit()));
    },
  };
  return { width, customized: custom !== null, resizing, handleProps };
}
