// Whether this server has the guide (docs/guide-in-ask-design.md §8 Q1 = A): it answers only on the server's own
// DEEPSEEK_API_KEY, and `GET /auth/capabilities` says whether it holds one (`helpAsk`). Only a server that says so
// has a guide: one that says no, predates the field, or cannot be read shows no ✦ and no "Ask the assistant" anywhere.
// Until the read has finished the answer is no, so the entrances never flash in and out. Read by the entrances
// themselves, so a page with none (a share link, /privacy) asks nothing.

import { useQuery } from '@tanstack/react-query';
import { useGuide } from './guide';
import { serverCapabilitiesQuery } from './managedRunner';

export function useGuideAvailable(): boolean {
  const { enabled } = useGuide();
  const capabilities = useQuery({ ...serverCapabilitiesQuery(), enabled });
  return enabled && capabilities.data?.helpAsk?.enabled === true;
}
