/** The window event the guide panel (lib/guide) listens for: open it on a question, an article or a conversation. */
export const GUIDE_EVENT = 'orbit:guide';

export interface OpenGuide {
  /** A question the guide starts from (a Help center search with no match hands its words over). */
  query?: string | null;
  /** An article's slug, attached as the conversation's context ("Ask the guide about this"). */
  article?: string | null;
  /** The conversation to continue (◷ past conversations), or null for a new one. */
  askSession?: string | null;
}

/** Open the guide from anywhere, without importing its panel (the /help pages sit outside it). */
export function openGuide(detail: OpenGuide): void {
  window.dispatchEvent(new CustomEvent<OpenGuide>(GUIDE_EVENT, { detail }));
}
