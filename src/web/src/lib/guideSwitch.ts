// Whether this server has the guide (docs/guide-in-ask-design.md §8 Q1 = A): it answers only on the server's own
// DEEPSEEK_API_KEY, and `GET /auth/capabilities` says whether it holds one (`helpAsk`). Only a server that says so
// has a guide: one that says no, predates the field, or cannot be read shows no ✦ and no "Ask the guide" anywhere.
// Until the read has finished the answer is no, so the entrances never flash in and out.

import { useQuery } from '@tanstack/react-query';
import { serverCapabilitiesQuery } from './managedRunner';

export function useGuideOffered(ask = true): boolean {
  const capabilities = useQuery({ ...serverCapabilitiesQuery(), enabled: ask });
  return ask && capabilities.data?.helpAsk?.enabled === true;
}
