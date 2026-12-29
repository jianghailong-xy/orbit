import { createPortal } from 'react-dom';
import { LandingDetailsPanel } from '../components/LandingDetailsPanel';
import { useOpenLanding } from '../lib/landingPanel';

/** The shell's part for a card drawn without it: the panel its details open in, on the body. */
export function LandingPanelHost() {
  const landing = useOpenLanding();
  return landing ? createPortal(<LandingDetailsPanel landing={landing} />, document.body) : null;
}
