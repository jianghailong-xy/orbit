/** The window event the help drawer (lib/helpDrawer) listens for: open it on an article. Asking is the guide's (lib/guide/openGuide). */
export const HELP_DRAWER_EVENT = 'orbit:help-drawer';

export interface OpenHelpDrawer {
  /** The article to read, or null for the article list. */
  slug?: string | null;
}

/** Open the help drawer from anywhere, without importing the drawer itself (the /help pages sit outside it). */
export function openHelpDrawer(detail: OpenHelpDrawer): void {
  window.dispatchEvent(new CustomEvent<OpenHelpDrawer>(HELP_DRAWER_EVENT, { detail }));
}
