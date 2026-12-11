import { useEffect, type ComponentProps, type CSSProperties } from 'react';
import type { SideFit } from '../../lib/panelLayout';
import { PanelResizer } from './PanelResizer';

export interface PanelWidth {
  handleProps: ComponentProps<'div'>;
}

type Props = Omit<ComponentProps<'aside'>, 'onClose'> & {
  mode: SideFit | 'phone';
  width?: CSSProperties['width'];
  resize?: PanelWidth;
  phone?: 'page' | 'sheet' | 'drawer';
  label?: string;
  onClose?: () => void;
};

export function SidePanel({ mode, width, resize, phone = 'page', label, onClose, children, className = '', style, ...props }: Props) {
  useEffect(() => {
    if (mode !== 'over' || !onClose) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      if (document.querySelector('[aria-modal="true"], [role="menu"], [role="listbox"]')) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [mode, onClose]);
  const surface = mode === 'phone' ? `side-panel--${phone}` : mode === 'over' ? 'side-panel--over panel--float' : 'panel';
  return (
    <>
      {mode === 'docked' && resize && (
        <PanelResizer
          aria-label={label ? `Resize ${label}` : undefined}
          {...resize.handleProps}
          className={`side-panel-resizer ${resize.handleProps.className ?? ''}`.trim()}
        />
      )}
      <aside {...props} aria-label={label} className={`${className} ${surface}`.trim()} style={{ width, ...style }}>
        {children}
      </aside>
    </>
  );
}
