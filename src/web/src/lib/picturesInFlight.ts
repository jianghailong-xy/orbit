import { useSyncExternalStore } from 'react';

// Pictures the transcript is fetching (Transcript's resolveLoadedImageUrl), so a cold open's reveal
// can wait for them (useRevealHeld). Global, not per session: one still coming for the session just
// left counts too, which the hold's cap bounds.
let inFlight = 0;
const listeners = new Set<() => void>();

/** Count a picture in flight until `loading` settles. Listeners hear only when the count crosses zero. */
export function trackPicture<T>(loading: Promise<T>): Promise<T> {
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

/** Whether any picture is still coming. Re-renders only when that answer changes. */
export function usePicturesInFlight(): boolean {
  return useSyncExternalStore(subscribe, anyNow, anyNow);
}
