// Orbit Wiki's articles (contracts/wiki.contract.json `articles`, migration 0317, criterion 9): the
// view a person reads — each topic's article, footnoted to the entries it was written from. The
// entries stay the store; an article is a cache of them. wikiContract.spec.ts holds every constant
// below to the contract JSON.

import type { WikiEntry, WikiEntryKind, WikiEntryStatus, WikiTrust } from './wiki';

/**
 * A category a topic is filed under (contract `articles.categories`): the space's own, never a closed set. The key is a
 * slug, and the directory lists each category by its own title.
 */
export interface WikiArticleCategoryRef {
  key: string;
  title: string;
}

/** `article` is a topic's one article; a split topic has an `overview` (part 0) and `subtopic` parts. */
export const WIKI_ARTICLE_KINDS = ['article', 'overview', 'subtopic'] as const;
export type WikiArticleKind = (typeof WIKI_ARTICLE_KINDS)[number];

/** The numbers articles are written and checked by (contract `articles.rules`). */
export const WIKI_ARTICLE_RULES = {
  /** An article's kept sentences, in characters: the writer aims inside [minChars, maxChars]… */
  minChars: 400,
  /** …and the server cuts what passes this. */
  maxChars: 900,
  /** A topic with more entries than this is split into subtopic articles and an overview. */
  splitAbove: 45,
  /** The size a subtopic group is aimed at, the most groups a topic is split into, and the smallest
   *  group kept on its own (a smaller one folds into its nearest). */
  groupTarget: 40,
  groupsMax: 40,
  groupMin: 8,
  /** The most entries one article is written from: the best-supported of its pool. */
  entriesPerArticle: 30,
  titleMaxChars: 120,
  /** The most Markdown one part may carry. */
  markdownMaxChars: 20_000,
  /**
   * The floor of membership's text step (`articles.membership.order`): an entry whose best tf-idf
   * cosine against the topics is under it is close to none, and is in no topic. Chosen from the
   * score distribution of the demo's misfiled fixture: the SQL DDL conventions' best scores were
   * 0.01-0.06 against whichever topic their weak words touched, a genuine wiki fit scored 0.26 and
   * the demo's own text-step entry 0.13 — the floor sits between them.
   */
  textFloor: 0.1,
} as const;

/**
 * The most entries an article's read lists under it (contract `articles.reads.article`): an overview is
 * written from its whole topic, which can run to hundreds, so the read carries every id and the first
 * this many of the entries — the cited ones first — as the topic's own page does.
 */
export const WIKI_ARTICLE_ENTRIES_LISTED = 200;

/**
 * The server's `articles` job (contract `articles.job`, `jobs.kindRuns.articles`): the articles written by
 * the wiki worker with the System model, for an account the executor switch gives the server.
 */
export const WIKI_ARTICLES_JOB = {
  /** The step every model call of the job is filed under: the queue's default wait limit and call budget. */
  step: 'articles',
  /**
   * Background work (`jobs.priority`): it is made after a maintenance run, and waits behind what the owner asked for.
   * Until it is first claimed it also waits for its space's next maintenance round — one round, never a second
   * (the owner's decision of 2026-10-10) — which takes its turn without any change of priority.
   */
  priority: 0,
  /** max_tokens of one article, overview or subtopic call: far above the 900 characters the server keeps. */
  articleMaxTokens: 4096,
  /** max_tokens of one group's name: a short title, with room for a model that says a sentence first. */
  nameMaxTokens: 512,
  /** Calls of one topic in flight at once: the queue's own cap for one job (modelQueue.concurrency.perJob). */
  parallel: 4,
  /** How long a job with no snapshot to name waits for the one it asked for, before it writes without a ref. */
  snapshotWaitSeconds: 900,
  /** Slugs one derivation call names topics for (contract `articles.derivation`), and its max_tokens. */
  deriveBatch: 40,
  deriveMaxTokens: 4096,
  /** The entry titles a derivation call is shown for each slug. */
  deriveTitlesPerSlug: 5,
} as const;

/**
 * A topic the articles job derives for a slug its space's entries name (contract `articles.derivation`): its display
 * name, what it covers, and the category it is filed under, all named by the System model from the entries.
 */
export interface WikiDerivedTopic {
  slug: string;
  title: string;
  description: string;
  /** The category's key, a slug, and its display name. */
  category: string;
  categoryTitle: string;
}

/** The most characters of a derived topic's title, description, and category title (contract `articles.derivation`). */
export const WIKI_DERIVED_TOPIC_LIMITS = {
  titleMaxChars: 60,
  descriptionMaxChars: 300,
  categoryTitleMaxChars: 60,
} as const;

/**
 * What derivation is given (contract `articles.derivation`): each slug the space's active, untainted entries name that is
 * no topic of the space, with how many entries name it and some of their titles, and the categories the space's topics
 * are filed under already. Null when the space is not derived: it holds a topic derivation did not write.
 */
export interface WikiTopicDerivation {
  slugs: Array<{ slug: string; entries: number; titles: string[] }>;
  categories: WikiArticleCategoryRef[];
}

/**
 * An article's length as the contract counts it (`articles.rulesNote`): characters — Unicode code
 * points, so a Chinese character is one — of the text given, which is its kept sentences.
 */
export function wikiArticleChars(text: string): number {
  let n = 0;
  for (const _ch of text) n += 1;
  return n;
}

// ── Wire types ─────────────────────────────────────────────────────────────────────────────────

/** One sentence of an article, and the footnote numbers it carries (1-based, into `footnotes`). */
export interface WikiArticleSentence {
  text: string;
  notes: number[];
}

/** A run of sentences under one heading; the lead has none. */
export interface WikiArticleBlock {
  heading: string | null;
  sentences: WikiArticleSentence[];
}

/** What one footnote number names: an entry, at the revision the article was written from. */
export interface WikiArticleCitation {
  n: number;
  entryId: string;
  revision: number;
}

/** A footnote as a reader gets it: the citation, and the entry it names as that entry stands now
 *  (null when it no longer exists). */
export interface WikiArticleFootnote extends WikiArticleCitation {
  entry: {
    id: string;
    kind: WikiEntryKind;
    title: string;
    summary: string;
    status: WikiEntryStatus;
    trust: WikiTrust;
    currentRevision: number;
  } | null;
}

/** What the validation did to one part (contract `articles.validation`). */
export interface WikiArticleStats {
  /** Sentences the model wrote, and how many were deleted for want of a valid footnote… */
  sentences: number;
  sentencesDeleted: number;
  /** …footnote markers it wrote, and how many were stripped (out of range, another topic's, no entry)… */
  markers: number;
  markersStripped: number;
  /** …sentences cut to keep the article within rules.maxChars… */
  sentencesTrimmed: number;
  /** …and what is left: characters of the kept sentences, and footnotes. */
  chars: number;
  footnotes: number;
}

/** One part as the directory and the index name it. */
export interface WikiArticlePartRef {
  part: number;
  kind: WikiArticleKind;
  title: string;
  /** Entries it was written from. */
  entryCount: number;
}

/** `GET /api/wiki/spaces/:id/articles`: categories → topics → the article and its subtopic parts. */
export interface WikiArticleDirectory {
  spaceId: string;
  /** The space's own categories, A to Z by title. */
  categories: Array<WikiArticleCategoryRef & { topics: WikiArticleDirectoryTopic[] }>;
  /** Topics nothing has filed under a category. */
  uncategorized: WikiArticleDirectoryTopic[];
}

export interface WikiArticleDirectoryTopic {
  slug: string;
  title: string;
  description: string | null;
  category: string | null;
  /** Part 0, when the topic has articles. */
  article: (WikiArticlePartRef & { generatedAt: string }) | null;
  /** The subtopic articles under an overview, in order. */
  parts: WikiArticlePartRef[];
}

/** `GET /api/wiki/spaces/:id/articles/:slug[/:part]`. */
export interface WikiArticleView {
  spaceId: string;
  topic: { slug: string; title: string; category: string | null; categoryTitle: string | null };
  part: number;
  kind: WikiArticleKind;
  title: string;
  blocks: WikiArticleBlock[];
  footnotes: WikiArticleFootnote[];
  entryCount: number;
  /** Every entry it was written from: the pool its generation stored. */
  entryIds: string[];
  /** Those entries as they stand now, the cited ones first, at most `WIKI_ARTICLE_ENTRIES_LISTED`. */
  entries: WikiEntry[];
  chars: number;
  generatedAt: string;
  ref: string | null;
  model: string | null;
  /** The overview a subtopic article belongs to. */
  overview: WikiArticlePartRef | null;
  /** The subtopic articles of this topic, whichever part this is. */
  parts: WikiArticlePartRef[];
}

/** `GET /api/wiki/spaces/:id/article-index`: every article, A to Z. */
export interface WikiArticleIndex {
  spaceId: string;
  items: Array<WikiArticlePartRef & {
    /** A to Z, or `#` for a title that does not start with a Latin letter. */
    initial: string;
    topic: { slug: string; title: string };
  }>;
}

/** `POST /api/runner/wiki/spaces/:id/article-plan`: which topics' articles need writing. */
export interface WikiArticlePlan {
  spaceId: string;
  /** Active, untainted entries the plan filed, and those no topic took. */
  entries: number;
  unassigned: number;
  topics: Array<{
    slug: string;
    title: string;
    category: string | null;
    entryCount: number;
    entrySetSha256: string;
    /** The fingerprint the topic's part 0 was written from, or null before its first article. */
    articleSha256: string | null;
    generatedAt: string | null;
    /** It has entries, and no article written from exactly them. */
    changed: boolean;
  }>;
}

/** One entry as an article is written from it. */
export interface WikiArticleInputEntry {
  id: string;
  revision: number;
  kind: WikiEntryKind;
  title: string;
  summary: string;
  fields: Record<string, unknown>;
  /** The repo-relative paths it names: what the grouping weighs first. */
  paths: string[];
  /** First-hand sources on its current revision: how corroborated it is. */
  sources: number;
  trust: WikiTrust;
  recordedAt: string;
}

/** `GET /api/runner/wiki/spaces/:id/articles/:slug/input`. */
export interface WikiArticleInput {
  spaceId: string;
  topic: { slug: string; title: string; category: string | null; description: string | null };
  entrySetSha256: string;
  articleSha256: string | null;
  entries: WikiArticleInputEntry[];
}

/** One part of `POST /api/runner/wiki/spaces/:id/articles/:slug`. */
export interface WikiArticlePartInput {
  part: number;
  kind: WikiArticleKind;
  title: string;
  markdown: string;
  /** The entry each footnote marker names: [n] is notes[n-1]. */
  notes: string[];
  /** A subtopic part's group: the entries it was written about. */
  entries?: string[];
}

export interface WikiArticleWriteRequest {
  /** The fingerprint of the entries the parts were written from, as the input route gave it. */
  entrySetSha256: string;
  ref?: string;
  model?: string;
  articles: WikiArticlePartInput[];
}

export interface WikiArticleWriteResult {
  spaceId: string;
  slug: string;
  /** The parts were stored; false when nothing was (unchanged, or part 0 kept no sentence). */
  written: boolean;
  /** The stored articles were written from exactly these entries already. */
  unchanged: boolean;
  /** Why nothing was written, when that was not `unchanged`. */
  reason: string | null;
  parts: Array<{ part: number; kind: WikiArticleKind; title: string; kept: boolean; stats: WikiArticleStats }>;
  stats: WikiArticleStats;
}
