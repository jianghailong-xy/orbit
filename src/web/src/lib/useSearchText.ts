import { useEffect, useState } from 'react';

/** How long typing has to pause before a search goes out — the ⌘K palette's own debounce. */
export const SEARCH_PAUSE_MS = 200;

/**
 * The text a search-as-you-type box should actually ask the server for: `text` once typing has
 * paused for SEARCH_PAUSE_MS, so a quickly typed word is one request rather than one per letter.
 * Blank text passes at once — a blank query is the recents list, and clearing the box should not
 * leave the last search's answer up for a beat.
 *
 * Pair it with `placeholderData: keepPreviousData` on the query, or each new search still blanks
 * the list while it is in flight.
 */
export function useSearchText(text: string): string {
  const [settled, setSettled] = useState(text);
  useEffect(() => {
    if (!text) {
      setSettled('');
      return;
    }
    const t = setTimeout(() => setSettled(text), SEARCH_PAUSE_MS);
    return () => clearTimeout(t);
  }, [text]);
  return settled;
}
