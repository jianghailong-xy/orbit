import { useSyncExternalStore } from 'react';

// Loads that change what a cold open draws and that no query observer stands for, so its reveal can wait
// for them (useRevealHeld): the pictures the transcript fetches (Transcript's resolveLoadedImageUrl), and
// the composer band's Agents row. Global, not per session: one still coming for the
// session just left counts too, which the hold's cap bounds.
let inFlight = 0;
const listeners = new Set<() => void>();

/** Count a load in flight until `loading` settles. Listeners hear only when the count crosses zero. */
export function trackLoad<T>(loading: Promise<T>): Promise<T> {
  if (inFlight++ === 0) for (const listener of listeners) listener();
  const done = (): void => {
    if (--inFlight === 0) for (const listener of listeners) listener();
  };
  loading.then(done, done);
  return loading;
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const anyNow = (): boolean => inFlight > 0;

/** Whether any load is still coming. Re-renders only when that answer changes. */
export function useLoadsInFlight(): boolean {
  return useSyncExternalStore(subscribe, anyNow, anyNow);
}
