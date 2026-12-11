import type { ComponentProps } from 'react';

export function PanelResizer(props: ComponentProps<'div'>) {
  return <div role="separator" tabIndex={0} aria-orientation="vertical" {...props} style={{ ...props.style, touchAction: 'none' }} />;
}
