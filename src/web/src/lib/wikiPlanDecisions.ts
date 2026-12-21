import { useCallback, useSyncExternalStore } from 'react';
import type { WikiPlanPreviewStop, WikiPlanStopDecision } from './wikiPlanPreview';

/**
 * A plan card's review, shared by its card in the chat and its Preview in wiki (board wiki-plan-change-diff 04 ① g): the
 * Keep or Drop of each change, the change the preview is on, and whether the preview is open. Kept per draft in
 * sessionStorage, so it outlives Close, Esc and a reload of the tab, and the card's Apply sends the same drops the bar's
 * does. A review is tied to the changes it was made on: once the card's changes differ (an edit), it starts again.
 */

export interface WikiPlanReview {
  decisions: ReadonlyMap<number, WikiPlanStopDecision>;
  at: number;
  open: boolean;
}

interface Stored {
  sig: string;
  decisions: Array<[number, WikiPlanStopDecision]>;
  at: number;
  open: boolean;
}

const EMPTY: WikiPlanReview = { decisions: new Map(), at: 0, open: false };
const listeners = new Set<() => void>();
// The review each draft's snapshot was made from, so a render reads the same object until it changes.
const snapshots = new Map<string, { raw: string | null; review: WikiPlanReview }>();

const keyOf = (draftId: string) => `orbit.wikiPlanReview.${draftId}`;
export const wikiPlanReviewSig = (stops: readonly WikiPlanPreviewStop[]): string => stops.map((stop) => stop.ids.join(',')).join('|');

function storage(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
}

function read(draftId: string, sig: string): WikiPlanReview {
  const raw = storage()?.getItem(keyOf(draftId)) ?? null;
  const cached = snapshots.get(draftId);
  if (cached && cached.raw === raw) return cached.review;
  let review = EMPTY;
  if (raw) {
    try {
      const stored = JSON.parse(raw) as Stored;
      if (stored.sig === sig) review = { decisions: new Map(stored.decisions), at: stored.at, open: stored.open };
    } catch {
      review = EMPTY;
    }
  }
  snapshots.set(draftId, { raw, review });
  return review;
}

function write(draftId: string, sig: string, review: WikiPlanReview | null): void {
  const store = storage();
  if (review === null) store?.removeItem(keyOf(draftId));
  else store?.setItem(keyOf(draftId), JSON.stringify({ sig, decisions: [...review.decisions], at: review.at, open: review.open } satisfies Stored));
  for (const listener of listeners) listener();
}

/** Forget a card's review: once it is applied or discarded there is nothing left to decide. */
export function clearWikiPlanReview(draftId: string): void {
  write(draftId, '', null);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key?.startsWith('orbit.wikiPlanReview.')) listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

/** A card's review, and the way to change it; `stops` are its preview's, null while the preview is not read yet. */
export function useWikiPlanReview(
  draftId: string,
  stops: readonly WikiPlanPreviewStop[] | null,
): [WikiPlanReview, (change: (was: WikiPlanReview) => WikiPlanReview | null) => void] {
  const sig = stops ? wikiPlanReviewSig(stops) : null;
  const review = useSyncExternalStore(
    subscribe,
    () => (sig === null ? EMPTY : read(draftId, sig)),
    () => EMPTY,
  );
  const update = useCallback(
    // A change answering null forgets the review.
    (change: (was: WikiPlanReview) => WikiPlanReview | null) => {
      if (sig === null) return;
      write(draftId, sig, change(read(draftId, sig)));
    },
    [draftId, sig],
  );
  return [review, update];
}
