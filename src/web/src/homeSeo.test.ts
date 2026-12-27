// @vitest-environment jsdom
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ENGINE_CLI_NAMES, HELP_ADMIN_CATEGORY, HELP_CATEGORIES } from '@orbit/shared';
import { describe, expect, it } from 'vitest';
import { renderHomeDocument } from './entry-home-ssr';
import { buildHelpFaqJsonLd, buildHomeHeadHtml, buildHomeJsonLd, HELP_FAQ, HOME_SEO } from './lib/homeSeo';

const publicFile = (name: string) => resolve(process.cwd(), 'public', name);

describe('homepage SEO and GEO metadata', () => {
  it('keeps title and meta description within search-snippet length budgets', () => {
    expect(HOME_SEO.title.length).toBeGreaterThan(20);
    expect(HOME_SEO.title.length).toBeLessThanOrEqual(60);
    expect(HOME_SEO.description.length).toBeGreaterThan(100);
    expect(HOME_SEO.description.length).toBeLessThanOrEqual(160);
  });

  it('emits valid Schema.org Organization, WebSite, and SoftwareApplication JSON-LD for the homepage and FAQPage for /help', () => {
    const data = buildHomeJsonLd('0.2.4-beta.6');
    expect(data['@context']).toBe('https://schema.org');
    const graph = data['@graph'] as Array<Record<string, unknown>>;
    const byType = new Map(graph.map((node) => [String(node['@type']), node]));

    expect([...byType.keys()]).toEqual(['Organization', 'WebSite', 'SoftwareApplication']);

    const app = byType.get('SoftwareApplication')!;
    expect(app.license).toBeUndefined();
    expect(app.softwareVersion).toBe('0.2.4-beta.6');
    expect(app.downloadUrl).toBe('https://orbitd.io/download');
    expect(app.url).toBe('https://orbitd.io/');

    expect((app.featureList as string[]).join('\n')).toMatch(/preview URLs.*hosted services/);
    expect(HELP_FAQ.find((item) => item.question.startsWith('What is Orbit Cloud'))?.answer).toMatch(
      /preview URL.*hosted service/,
    );

    const faq = buildHelpFaqJsonLd();
    expect(faq['@context']).toBe('https://schema.org');
    expect(faq['@type']).toBe('FAQPage');
    expect(faq.url).toBe('https://orbitd.io/help');
    const entities = faq.mainEntity as Array<{ name: string; acceptedAnswer: { text: string } }>;
    expect(entities.map((e) => ({ question: e.name, answer: e.acceptedAnswer.text }))).toEqual(HELP_FAQ);
  });

  it('generates complete head tags and parseable JSON-LD with no executable inline scripts', () => {
    const headHtml = buildHomeHeadHtml('1.0.0');
    const doc = new DOMParser().parseFromString(`<!doctype html><html><head>${headHtml}</head><body></body></html>`, 'text/html');

    expect(doc.title).toBe(HOME_SEO.title);
    expect(doc.querySelector('meta[name="description"]')?.getAttribute('content')).toBe(HOME_SEO.description);
    expect(doc.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe('https://orbitd.io/');
    expect(doc.querySelector('link[rel="alternate"][type="text/plain"]')?.getAttribute('href')).toBe(
      'https://orbitd.io/llms.txt',
    );
    expect(doc.querySelector('meta[property="og:image"]')?.getAttribute('content')).toBe('https://orbitd.io/og-image.png');
    expect(doc.querySelector('meta[name="twitter:card"]')?.getAttribute('content')).toBe('summary_large_image');

    const scripts = [...doc.querySelectorAll('script')];
    expect(scripts).toHaveLength(1);
    expect(scripts[0].getAttribute('type')).toBe('application/ld+json');
    const parsed = JSON.parse(scripts[0].textContent ?? '{}');
    expect(parsed['@context']).toBe('https://schema.org');
  });

  it('statically renders complete semantic HTML with strict heading hierarchy and no FAQ section on the homepage', () => {
    const { bodyHtml } = renderHomeDocument('1.0.0');
    const doc = new DOMParser().parseFromString(`<!doctype html><html><body>${bodyHtml}</body></html>`, 'text/html');

    expect(doc.querySelector('header')).not.toBeNull();
    expect(doc.querySelector('main')).not.toBeNull();
    expect(doc.querySelector('footer')).not.toBeNull();
    expect(doc.querySelector('#faq')).toBeNull();

    const h1s = [...doc.querySelectorAll('h1')];
    expect(h1s).toHaveLength(1);
    expect(h1s[0].textContent).toBe('Distributed machines. Collaborating agents. Complex projects.');

    // Heading outline never skips levels (h1 -> h2 -> h3) and never leaks h4 mockup labels.
    const headings = [...doc.querySelectorAll('h1, h2, h3, h4, h5, h6')].map((el) => Number(el.tagName.slice(1)));
    expect(headings).not.toContain(4);
    for (let i = 1; i < headings.length; i += 1) {
      expect(headings[i] - headings[i - 1]).toBeLessThanOrEqual(1);
    }

    const deploys = doc.querySelector('#deploys');
    expect(deploys?.querySelector('h2')?.textContent).toContain('Live URLs, straight from your agents.');
    expect(deploys?.textContent).toContain('Make preview public?');

    const text = doc.body.textContent ?? '';
    for (const engineName of Object.values(ENGINE_CLI_NAMES)) {
      expect(text).toContain(engineName);
    }
    expect(text).not.toContain('Questions, answered plainly.');
    expect(text).not.toMatch(/open[- ]source/i);
    expect(text).not.toMatch(/\bMIT\b/);
    expect(text).not.toMatch(/self[- ]?host/i);
    expect(HOME_SEO.description).not.toMatch(/open[- ]source|\bMIT\b|self[- ]?host/i);
    expect(JSON.stringify(buildHomeJsonLd('1.0.0'))).not.toMatch(/open[- ]source|opensource\.org|\bMIT\b|self[- ]?host/i);
    expect(JSON.stringify(buildHelpFaqJsonLd())).not.toMatch(/open[- ]source|opensource\.org|\bMIT\b|self[- ]?host/i);
  });
});

describe('public crawl and AI discovery assets', () => {
  it('ships a 1200x630 PNG social card at public/og-image.png', () => {
    const path = publicFile('og-image.png');
    expect(existsSync(path)).toBe(true);
    const buf = readFileSync(path);
    // PNG magic bytes + IHDR width (bytes 16..19) and height (bytes 20..23), big-endian.
    expect(buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
    expect(buf.readUInt32BE(16)).toBe(1200);
    expect(buf.readUInt32BE(20)).toBe(630);
  });

  it('ships robots.txt welcoming search and AI crawlers while disallowing private and share paths', () => {
    const robots = readFileSync(publicFile('robots.txt'), 'utf8');
    expect(robots).toContain('User-agent: *');
    for (const bot of ['OAI-SearchBot', 'GPTBot', 'ClaudeBot', 'PerplexityBot', 'Google-Extended']) {
      expect(robots).toContain(`User-agent: ${bot}`);
    }
    for (const allowed of ['Allow: /', 'Allow: /download', 'Allow: /help', 'Allow: /llms.txt']) {
      expect(robots).toContain(allowed);
    }
    for (const disallowed of ['/api/', '/s/', '/g/', '/login', '/settings/', '/workspaces/', '/sessions/', '/home.html']) {
      expect(robots).toContain(`Disallow: ${disallowed}`);
    }
    expect(robots).toContain('Sitemap: https://orbitd.io/sitemap.xml');

    const privateRobots = readFileSync(publicFile('robots-private.txt'), 'utf8');
    expect(privateRobots).toContain('Disallow: /');
    expect(privateRobots).not.toContain('orbitd.io');
  });

  it('ships a valid sitemap.xml listing all public pages and non-admin help categories', () => {
    const xml = readFileSync(publicFile('sitemap.xml'), 'utf8');
    const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/gu)].map((m) => m[1]);
    expect(locs).toContain('https://orbitd.io/');
    expect(locs).toContain('https://orbitd.io/download');
    expect(locs).toContain('https://orbitd.io/help');
    expect(locs).toContain('https://orbitd.io/privacy');
    expect(locs).toContain('https://orbitd.io/delete-account');
    expect(locs).toContain('https://orbitd.io/delete-data');

    for (const category of HELP_CATEGORIES) {
      const url = `https://orbitd.io/help/${category.slug}`;
      if (category.slug === HELP_ADMIN_CATEGORY) {
        expect(locs).not.toContain(url);
      } else {
        expect(locs).toContain(url);
      }
    }
  });

  it('ships an llmstxt.org-compliant llms.txt naming all nine engines and public links', () => {
    const llms = readFileSync(publicFile('llms.txt'), 'utf8');
    expect(llms.startsWith('# Orbit\n')).toBe(true);
    expect(llms).toContain('\n> Orbit is a control plane');
    expect(llms).not.toMatch(/open[- ]source|\bMIT\b/i);
    for (const engineName of Object.values(ENGINE_CLI_NAMES)) {
      expect(llms).toContain(`- ${engineName}`);
    }
    for (const url of [
      'https://orbitd.io/',
      'https://orbitd.io/download',
      'https://orbitd.io/help',
      'https://orbitd.io/runner-setup.md',
      'https://orbitd.io/privacy',
      'https://github.com/jianghailong-xy/orbit',
    ]) {
      expect(llms).toContain(url);
    }
  });
});
