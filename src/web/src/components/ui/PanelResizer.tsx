import type { ComponentProps } from 'react';

export function PanelResizer(props: ComponentProps<'div'>) {
  return <div {...props} style={{ ...props.style, touchAction: 'none' }} />;
}
