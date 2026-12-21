import { useIsFetching } from '@tanstack/react-query';
import type { Query } from '@tanstack/react-query';

// A read something on the page is drawn from and has no answer for yet: a card that will appear, or
// grow, once it comes. A refetch of a read that has an answer changes nothing it draws until the
// answer differs, and a read nothing draws from draws nothing, so neither counts.
const firstRead = (query: Query): boolean => query.state.data === undefined && query.getObserversCount() > 0;

/** Whether any read the page draws from is still on its way for the first time. Lets a cold open's
 *  reveal (useRevealHeld) wait for every card around and among its rows, whatever read each comes from. */
export function useFirstReadsInFlight(): boolean {
  return useIsFetching({ predicate: firstRead }) > 0;
}
