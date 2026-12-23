import { usePanelWidth } from './usePanelWidth';

/** What the page keeps beside the panel when it is dragged wider. */
const KEEP_MAIN = 360;
const DEFAULT_WIDTH = 380;

/** The dragged width of the column the Help center and the guide share, kept on the device. */
export function useHelpPanelWidth() {
  const { width, resizing, handleProps } = usePanelWidth({
    key: 'orbit.helpPanelWidth', initial: DEFAULT_WIDTH, min: 320, max: 800, edge: 'left',
    // The handle stands between the page and the panel. A narrow window still gets the default width.
    keepBeside: (handle) => {
      const main = handle?.previousElementSibling?.clientWidth;
      const panel = handle?.nextElementSibling?.clientWidth;
      return main && panel ? Math.max(DEFAULT_WIDTH, main + panel - KEEP_MAIN) : Infinity;
    },
  });
  return {
    width,
    resize: { handleProps: { ...handleProps, className: `help-panel-resizer${resizing ? ' resizing' : ''}` } },
  };
}
