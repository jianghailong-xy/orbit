import { useRef, type ReactElement, type ReactNode, type RefObject } from 'react';
import { Popover as BasePopover } from '@base-ui/react/popover';
import { OverlayScope } from './Overlay';
import { calloutArrowStyle, useFloating, useWholePixelOffsets, type FloatingProps } from './Floating';
import './Floating.css';

export interface PopoverProps extends Omit<FloatingProps, 'returnFocus'> {
  /** Where focus goes when it closes, in place of the rule below; a function is told what closed it ('' is code). */
  returnFocus?: FloatingProps['returnFocus'] | ((closeType: string) => boolean);
  trigger: ReactElement;
  title: ReactNode;
  children: ReactNode;
  openOnHover?: boolean;
  disabled?: boolean;
  initialFocus?: RefObject<HTMLElement | null>;
  /** As the replaced popover's `arrow.pointAtCenter`: above or below its trigger and aligned to one edge, the
   *  popover moves so its arrow points at the trigger's centre, and flips at the viewport's edge without sliding. */
  pointAtCenter?: boolean;
  /** False: no arrow, and 4px from the trigger instead of 12px, as the replaced popover without one (the New
   *  Session engine list). */
  arrow?: boolean;
  /** The room kept from the viewport's edges as the popover slides back inside it (default 8px); 0 for one the
   *  replaced popover slid flush to the edge (`align.overflow.shiftX`): the Plan usage popover on a phone. */
  collisionPadding?: number;
  /** False when the trigger is not a `<button>` but a span the page draws as a pill (P5.3: the composer's context
   *  gauge): the popover gives it the button role, a Tab stop, and Enter and Space. */
  nativeButton?: boolean;
}

/** Focus goes back to the trigger only when the keyboard (or code) closed the popover. A press outside it leaves
 *  focus where the press put it: handed back to the trigger, Safari draws its focus ring on it, and the ring stays. */
const keyboardCloseOnly = (closeType: string) => closeType === 'keyboard' || closeType === '';

export function Popover({ trigger, title, children, openOnHover = false, disabled, initialFocus, pointAtCenter = false, arrow = true,
  collisionPadding = 8, nativeButton = true, side = 'top', align = 'center', popupClassName, popupStyle, returnFocus, ...state }: PopoverProps) {
  const layer = useFloating(state);
  const popup = useRef<HTMLDivElement>(null);
  const anchor = useRef<HTMLButtonElement>(null);
  const pointAt = pointAtCenter && align !== 'center' ? align : undefined;
  const { positionerRef, ...offsets } = useWholePixelOffsets(anchor, arrow ? 12 : 4, collisionPadding, pointAt);
  // Above or below its trigger, it stays above or below: too tall for either side, Base UI would move it beside the
  // trigger, over the composer's next pill, whose hover then opened that pill's popover over this one.
  const vertical = side === 'top' || side === 'bottom';
  return <BasePopover.Root open={layer.open} onOpenChange={layer.setOpen} modal={false}>
    <BasePopover.Trigger ref={anchor} render={trigger} disabled={disabled} openOnHover={openOnHover} delay={100} closeDelay={100} nativeButton={nativeButton} />
    <BasePopover.Portal container={layer.container()}>
      <BasePopover.Positioner ref={positionerRef} side={side} align={align} {...offsets} collisionPadding={pointAt ? 0 : collisionPadding} positionMethod={layer.positionMethod} collisionAvoidance={vertical ? { fallbackAxisSide: 'none' } : undefined} className="orbit-floating-positioner" style={{ zIndex: layer.zIndex }}>
        <BasePopover.Popup ref={popup} initialFocus={initialFocus ?? popup} finalFocus={returnFocus ?? keyboardCloseOnly}
          className={`orbit-popover${popupClassName ? ` ${popupClassName}` : ''}`} style={popupStyle}>
          {arrow && <BasePopover.Arrow className="orbit-floating-arrow" style={calloutArrowStyle} />}
          {title != null && <BasePopover.Title className="orbit-popover-title">{title}</BasePopover.Title>}
          <OverlayScope>{children}</OverlayScope>
        </BasePopover.Popup>
      </BasePopover.Positioner>
    </BasePopover.Portal>
  </BasePopover.Root>;
}
