import { homeTranslator } from '@orbit/shared/i18n/home';
import { ALL_ENGINES, ENGINE_CLI_NAMES } from '@orbit/shared';

export const HOME_ORIGIN = 'https://orbitd.io';
export const HOME_REPO_URL = 'https://github.com/jianghailong-xy/orbit';

export function homeSeo(currency: 'USD' | 'CNY') {
  const language = currency === 'CNY' ? 'zh-Hans' : 'en';
  const origin = currency === 'CNY' ? 'https://orbitd.work' : HOME_ORIGIN;
  const t = homeTranslator(language);
  return {
    language,
    currency,
    siteName: 'Orbit',
    origin,
    url: `${origin}/`,
    title: t('title'),
    ogTitle: t('ogTitle'),
    description: t('description'),
    ogImage: `${origin}/og-image.png`,
    ogImageWidth: 1200,
    ogImageHeight: 630,
    ogImageAlt: t('ogImageAlt'),
    llmsUrl: `${origin}/llms.txt`,
    downloadUrl: `${origin}/download`,
    helpUrl: `${origin}/help`,
    repoUrl: HOME_REPO_URL,
  } as const;
}

export const HOME_SEO = homeSeo('USD');

export interface HomeFaqItem {
  question: string;
  answer: string;
}

function formatEngineList(language = 'en'): string {
  const names = ALL_ENGINES.map((engine) => ENGINE_CLI_NAMES[engine]);
  if (language === 'zh-Hans') return new Intl.ListFormat('zh-Hans').format(names);
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`;
}

/**
 * Visible FAQ on `/help` (`#faq`) and the exact source of its `FAQPage` JSON-LD.
 * Keeping both in one place ensures structured data always matches what visitors read.
 */
export const HELP_FAQ: ReadonlyArray<HomeFaqItem> = [
  {
    question: 'What is Orbit?',
    answer:
      'Orbit is a control plane for running and coordinating AI coding agents across your own Mac, Linux, and Windows machines and Orbit Cloud. It turns a goal into a task dependency graph that agents execute in parallel, while keeping plans, history, and human approvals in one place.',
  },
  {
    question: 'Which coding agent engines does Orbit support?',
    answer: `Orbit runs nine coding agent engines: ${formatEngineList()}. You choose the engine per session and use the subscriptions or API keys you already have, or group several accounts into a pool.`,
  },
  {
    question: 'How does Orbit connect to my own machines? Do I need open ports?',
    answer:
      'No. You install a small runner service on a Mac, Linux server, or Windows PC with one command, and it connects outward to Orbit—no inbound ports or port forwarding required. Each engine keeps its own sign-in on that machine, and agents use the repositories, tools, and network access already there.',
  },
  {
    question: 'What is Orbit Cloud, and do I need my own machines to start?',
    answer:
      'No—every account includes a cloud-based development environment (Cloud Machine) that wakes on messages, tasks, or schedules, plus elastic Linux, Windows, and Android sandboxes that agents spin up on demand and return at any time, and a shared Drive, so your first session needs no local setup. Agents can also give a running Linux sandbox an HTTPS preview URL, or promote it to a hosted app that stays up after the session ends. You can connect your own Mac, Linux, and Windows machines anytime with zero markup on your existing AI logins; Orbit is currently pre-1.0 and run on a best-effort basis with no SLA.',
  },
  {
    question: 'How do multiple agents work on one project without colliding?',
    answer:
      'A project coordinator splits a goal into tasks with explicit dependencies, and each session can run in its own isolated git worktree on a chosen machine. Agents attach verifiable evidence—command output, commits, or screenshots—before a task is confirmed done, and a separate landing policy verifies commits before they reach main.',
  },
  {
    question: 'Which platforms and devices does Orbit support?',
    answer:
      'Orbit runs in the browser and ships native apps for macOS (Apple Silicon), iPhone and iPad on the App Store, and Android as a signed APK. Push notifications open directly to the session waiting for your decision, key, or confirmation.',
  },
];

export function buildHomeJsonLd(appVersion?: string, currency: 'USD' | 'CNY' = 'USD'): Record<string, unknown> {
  const seo = homeSeo(currency);
  const t = homeTranslator(seo.language);
  const softwareApp: Record<string, unknown> = {
    '@type': 'SoftwareApplication',
    '@id': `${seo.origin}/#software`,
    name: seo.siteName,
    alternateName: t('alternateName'),
    inLanguage: seo.language,
    applicationCategory: 'DeveloperApplication',
    operatingSystem: 'Web, macOS, iOS, iPadOS, Android, Linux, Windows',
    description: seo.description,
    url: seo.url,
    downloadUrl: seo.downloadUrl,
    installUrl: `${seo.origin}/login`,
    softwareHelp: seo.helpUrl,
    isAccessibleForFree: true,
    offers: {
      '@type': 'Offer',
      price: '0',
      priceCurrency: currency,
    },
    featureList: [
      t('engines', { count: String(ALL_ENGINES.length), engines: formatEngineList(seo.language) }),
      t('runners'),
      t('parallel'),
      t('graphs'),
      t('wikiFeature'),
      t('cloudFeature'),
      t('hosting'),
      t('approvals'),
    ],
    publisher: { '@id': `${seo.origin}/#organization` },
    sameAs: HOME_REPO_URL,
  };
  if (appVersion) {
    softwareApp.softwareVersion = appVersion;
  }

  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Organization',
        '@id': `${seo.origin}/#organization`,
        name: seo.siteName,
        url: seo.url,
        logo: `${seo.origin}/icon-512.png`,
        sameAs: [HOME_REPO_URL],
      },
      {
        '@type': 'WebSite',
        '@id': `${seo.origin}/#website`,
        name: seo.siteName,
        url: seo.url,
        description: seo.description,
        publisher: { '@id': `${seo.origin}/#organization` },
      },
      softwareApp,
    ],
  };
}

export function buildHelpFaqJsonLd(): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    '@id': `${HOME_SEO.helpUrl}#faq`,
    url: HOME_SEO.helpUrl,
    mainEntity: HELP_FAQ.map((item) => ({
      '@type': 'Question',
      name: item.question,
      acceptedAnswer: {
        '@type': 'Answer',
        text: item.answer,
      },
    })),
  };
}

/** Safe JSON-LD serialization for embedding inside a `<script type="application/ld+json">` tag. */
export function serializeJsonLd(data: Record<string, unknown>): string {
  return JSON.stringify(data).replace(/</g, '\\u003c');
}

/** Builds the SEO/GEO `<head>` snippet injected into each prerendered homepage. */
export function buildHomeHeadHtml(appVersion?: string, currency: 'USD' | 'CNY' = 'USD'): string {
  const seo = homeSeo(currency);
  const t = homeTranslator(seo.language);
  const esc = (value: string) =>
    value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const jsonLd = serializeJsonLd(buildHomeJsonLd(appVersion, currency));
  return [
    `<title>${esc(seo.title)}</title>`,
    `<meta name="description" content="${esc(seo.description)}" />`,
    `<meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1" />`,
    `<link rel="canonical" href="${esc(seo.url)}" />`,
    `<link rel="alternate" type="text/plain" href="${esc(seo.llmsUrl)}" title="${esc(t('llmsTitle'))}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="${esc(seo.siteName)}" />`,
    `<meta property="og:locale" content="${seo.language === 'zh-Hans' ? 'zh_CN' : 'en_US'}" />`,
    `<meta property="og:url" content="${esc(seo.url)}" />`,
    `<meta property="og:title" content="${esc(seo.ogTitle)}" />`,
    `<meta property="og:description" content="${esc(seo.description)}" />`,
    `<meta property="og:image" content="${esc(seo.ogImage)}" />`,
    `<meta property="og:image:type" content="image/png" />`,
    `<meta property="og:image:width" content="${seo.ogImageWidth}" />`,
    `<meta property="og:image:height" content="${seo.ogImageHeight}" />`,
    `<meta property="og:image:alt" content="${esc(seo.ogImageAlt)}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${esc(seo.ogTitle)}" />`,
    `<meta name="twitter:description" content="${esc(seo.description)}" />`,
    `<meta name="twitter:image" content="${esc(seo.ogImage)}" />`,
    `<meta name="twitter:image:alt" content="${esc(seo.ogImageAlt)}" />`,
    `<script type="application/ld+json">${jsonLd}</script>`,
  ].join('\n    ');
}
