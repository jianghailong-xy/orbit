import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { buildHomeHeadHtml } from './lib/homeSeo';
import { HomePage } from './pages/HomePage';

/**
 * Build-time static renderer for the hosted homepage in USD and CNY.
 * Executed by `scripts/prerender-home.mjs` right after `vite build` so search engines, AI crawlers,
 * and social unfurlers receive the complete semantic HTML and JSON-LD without running JavaScript.
 */
export function renderHomeDocument(appVersion?: string, currency: 'USD' | 'CNY' = 'USD'): { headHtml: string; bodyHtml: string } {
  const bodyHtml = renderToStaticMarkup(
    <MemoryRouter initialEntries={['/']}>
      <HomePage currency={currency} />
    </MemoryRouter>,
  );
  return {
    headHtml: buildHomeHeadHtml(appVersion, currency),
    bodyHtml,
  };
}
