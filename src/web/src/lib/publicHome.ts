/**
 * Whether this deployment has its public homepage on (`ORBIT_HOMEPAGE=true`, off by default). Its root shows a
 * signed-out visitor the homepage (pages/HomePage.tsx) and its public pages show the Pricing and Privacy links
 * that go with it; any other deployment sends them straight to sign in and omits those links.
 * The web container marks the page it serves (src/web/homepage.sh).
 */
export function servesPublicHome(): boolean {
  return typeof document !== 'undefined' && document.documentElement.getAttribute('data-homepage') === 'on';
}
