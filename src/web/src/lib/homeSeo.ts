import { ALL_ENGINES, ENGINE_CLI_NAMES } from '@orbit/shared';

export const HOME_ORIGIN = 'https://orbitd.io';
export const HOME_REPO_URL = 'https://github.com/jianghailong-xy/orbit';

export const HOME_SEO = {
  siteName: 'Orbit',
  origin: HOME_ORIGIN,
  url: `${HOME_ORIGIN}/`,
  title: 'Orbit: distributed machines & agents for complex projects',
  ogTitle: 'Orbit — Distributed machines. Collaborating agents. Complex projects.',
  description:
    'Connect your machines and Orbit Cloud so coding agents (Claude Code, Codex, and seven more) collaborate on complex project graphs 24 hours a day.',
  ogImage: `${HOME_ORIGIN}/og-image.png`,
  ogImageWidth: 1200,
  ogImageHeight: 630,
  ogImageAlt:
    'Orbit — Distributed machines. Collaborating agents. Complex projects. Run nine coding agent engines across your own machines and Orbit Cloud 24 hours a day.',
  llmsUrl: `${HOME_ORIGIN}/llms.txt`,
  downloadUrl: `${HOME_ORIGIN}/download`,
  helpUrl: `${HOME_ORIGIN}/help`,
  repoUrl: HOME_REPO_URL,
} as const;

export interface HomeFaqItem {
  question: string;
  answer: string;
}

function formatEngineList(): string {
  const names = ALL_ENGINES.map((engine) => ENGINE_CLI_NAMES[engine]);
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
      'No—every account includes a cloud-based development environment (Cloud Machine) that wakes on messages, tasks, or schedules, plus elastic Linux, Windows, and Android sandboxes that agents spin up on demand and return at any time, and a shared Drive, so your first session needs no local setup. Agents can also give a running Linux sandbox an HTTPS preview URL, or promote it to a hosted service that stays up after the session ends. You can connect your own Mac, Linux, and Windows machines anytime with zero markup on your existing AI logins; Orbit is currently pre-1.0 and run on a best-effort basis with no SLA.',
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
  const softwareApp: Record<string, unknown> = {
    '@type': 'SoftwareApplication',
    '@id': `${HOME_ORIGIN}/#software`,
    name: HOME_SEO.siteName,
    alternateName: 'Orbit Agent Mission Control',
    applicationCategory: 'DeveloperApplication',
    operatingSystem: 'Web, macOS, iOS, iPadOS, Android, Linux, Windows',
    description: HOME_SEO.description,
    url: HOME_SEO.url,
    downloadUrl: HOME_SEO.downloadUrl,
    installUrl: `${HOME_ORIGIN}/login`,
    softwareHelp: HOME_SEO.helpUrl,
    isAccessibleForFree: true,
    offers: {
      '@type': 'Offer',
      price: '0',
      priceCurrency: currency,
    },
    featureList: [
      `Runs ${ALL_ENGINES.length} coding agent engines: ${formatEngineList()}`,
      'Outbound-only local runners for macOS, Linux, and Windows with no open ports',
      'Parallel agent sessions with isolated git worktrees and cross-machine delegation',
      'Project task dependency graphs with coordinator and evidence-verified completion',
      'A codebase wiki that maintains and checks itself, handed to every new agent session on any engine',
      'Orbit Cloud with a cloud development environment (Cloud Machine), elastic on-demand Linux, Windows, and Android sandboxes, and shared Drive',
      'Owner-only HTTPS preview URLs for running Linux sandboxes, and hosted services with write-only secrets that stay up after the session ends',
      'Human-in-the-loop approval cards for decisions, keys, and confirmations across Web, Mac, iOS, and Android',
    ],
    publisher: { '@id': `${HOME_ORIGIN}/#organization` },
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
        '@id': `${HOME_ORIGIN}/#organization`,
        name: HOME_SEO.siteName,
        url: HOME_SEO.url,
        logo: `${HOME_ORIGIN}/icon-512.png`,
        sameAs: [HOME_REPO_URL],
      },
      {
        '@type': 'WebSite',
        '@id': `${HOME_ORIGIN}/#website`,
        name: HOME_SEO.siteName,
        url: HOME_SEO.url,
        description: HOME_SEO.description,
        publisher: { '@id': `${HOME_ORIGIN}/#organization` },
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

/** Builds the SEO/GEO `<head>` snippet injected into the prerendered `home.html` for `orbitd.io/`. */
export function buildHomeHeadHtml(appVersion?: string, currency: 'USD' | 'CNY' = 'USD'): string {
  const esc = (value: string) =>
    value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const jsonLd = serializeJsonLd(buildHomeJsonLd(appVersion, currency));
  return [
    `<title>${esc(HOME_SEO.title)}</title>`,
    `<meta name="description" content="${esc(HOME_SEO.description)}" />`,
    `<meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1" />`,
    `<link rel="canonical" href="${esc(HOME_SEO.url)}" />`,
    `<link rel="alternate" type="text/plain" href="${esc(HOME_SEO.llmsUrl)}" title="Orbit documentation for LLMs" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="${esc(HOME_SEO.siteName)}" />`,
    `<meta property="og:locale" content="en_US" />`,
    `<meta property="og:url" content="${esc(HOME_SEO.url)}" />`,
    `<meta property="og:title" content="${esc(HOME_SEO.ogTitle)}" />`,
    `<meta property="og:description" content="${esc(HOME_SEO.description)}" />`,
    `<meta property="og:image" content="${esc(HOME_SEO.ogImage)}" />`,
    `<meta property="og:image:type" content="image/png" />`,
    `<meta property="og:image:width" content="${HOME_SEO.ogImageWidth}" />`,
    `<meta property="og:image:height" content="${HOME_SEO.ogImageHeight}" />`,
    `<meta property="og:image:alt" content="${esc(HOME_SEO.ogImageAlt)}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${esc(HOME_SEO.ogTitle)}" />`,
    `<meta name="twitter:description" content="${esc(HOME_SEO.description)}" />`,
    `<meta name="twitter:image" content="${esc(HOME_SEO.ogImage)}" />`,
    `<meta name="twitter:image:alt" content="${esc(HOME_SEO.ogImageAlt)}" />`,
    `<script type="application/ld+json">${jsonLd}</script>`,
  ].join('\n    ');
}
