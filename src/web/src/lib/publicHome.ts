/**
 * Whether this page is being served by Orbit's own hosted service. Its root shows a signed-out visitor the
 * public front page (pages/HomePage.tsx) and its public pages show hosted-only Pricing and Privacy links;
 * a server someone runs themselves sends them straight to sign in and omits those links.
 */
export function servesPublicHome(): boolean {
  return typeof window !== 'undefined' && window.location.hostname === 'orbitd.io';
}
