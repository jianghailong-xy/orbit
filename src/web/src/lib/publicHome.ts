/**
 * Whether this page is being served by Orbit's own hosted service. Its root shows a signed-out visitor the
 * public front page (pages/HomePage.tsx); a server someone runs themselves sends them straight to sign in.
 */
export function servesPublicHome(): boolean {
  return window.location.hostname === 'orbitd.io';
}
