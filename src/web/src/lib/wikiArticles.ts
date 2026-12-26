/**
 * The Wiki's articles on the web (criterion 10, mocks 11–16): the category directory beside every
 * reading page, a topic's article with its footnotes, Browse by category and the A–Z index — the
 * words those pages say and every reading of the article reads they say it about.
 *
 * ONE PLACE FOR THE WORDS, as in `lib/wiki.ts`: OrbitKit's `WikiArticleCopy` says the same sentences
 * and `WikiArticlesCopyParityTests` looks each one up here, so a literal written inside a component
 * would be a sentence iOS cannot see. The cases both ends are held to are
 * `src/shared/src/wiki-articles.fixture.json`.
 *
 * WHAT IS READ, NOT INVENTED. The directory, an article and the index are the server's three article
 * reads (contract `articles.reads`); the entries under an article are the ones its read says it was
 * written from (`entryIds`, and `entries` as they stand now — see `wikiArticleEntriesHint`). A count
 * the reads do not carry — how many sessions a footnote's entry came from, say — is read from the
 * entry when its card opens, or not drawn.
 */
import {
  formatUiNumber,
  type UiLanguage,
  type WikiArticleDirectory,
  type WikiArticleDirectoryTopic,
  type WikiArticleIndex,
  type WikiArticlePartRef,
  type WikiArticleView,
  type WikiEntryKind,
} from '@orbit/shared';
import { currentLanguage, currentTranslator, englishTranslator, type Translator } from './localeState';
import { WIKI_PATH, byChangedAtDesc, shortSha, wikiTopicGroups, type WikiEntry, type WikiSource } from './wiki';
import { wikiMonthDay } from './wikiReviewMode';

type WikiT = Translator['t'];
const enT: WikiT = englishTranslator.t;
const activeT = (): WikiT => currentTranslator().t;
const activeLang = (): UiLanguage => currentLanguage();

export type {
  WikiArticleDirectory,
  WikiArticleDirectoryTopic,
  WikiArticleFootnote,
  WikiArticleIndex,
  WikiArticlePartRef,
  WikiArticleSentence,
  WikiArticleView,
} from '@orbit/shared';

// ── Routes ──────────────────────────────────────────────────────────────────────────────────────

/**
 * A topic's article is the topic's page (design §12.1's `/wiki/:space/t/:topic`): part 0 there, and a
 * subtopic article one segment further. The page the design always meant to lead with a generated,
 * footnoted text is this one, so every link that already opens a topic lands on its article.
 */
export const wikiArticlePath = (spaceSlug: string, topicSlug: string, part = 0): string =>
  part > 0 ? `${WIKI_PATH}/${spaceSlug}/t/${topicSlug}/${part}` : `${WIKI_PATH}/${spaceSlug}/t/${topicSlug}`;
export const wikiBrowsePath = (spaceSlug: string): string => `${WIKI_PATH}/${spaceSlug}/browse`;
export const wikiIndexPath = (spaceSlug: string): string => `${WIKI_PATH}/${spaceSlug}/az`;

// ── The words ───────────────────────────────────────────────────────────────────────────────────

/** The directory: its three ways in, then the categories. `Contents` heads it in the phone drawer. */
export const WIKI_CONTENTS = enT('wiki.contents');
export const WIKI_DIRECTORY_HOME = enT('wiki.directoryHome');
export const WIKI_BROWSE = enT('wiki.browse');
export const WIKI_AZ_INDEX = enT('wiki.azIndex');
/** The heading over topics no category has been given (`uncategorized`). */
export const WIKI_OTHER_TOPICS = enT('wiki.otherTopics');

/** An article's head: the line under its tags. */
export function wikiArticleUpdated(
  article: Pick<WikiArticleView, 'generatedAt' | 'ref' | 'entryCount'>,
  t: WikiT = activeT(),
  lang: UiLanguage = activeLang(),
): string {
  const day = wikiMonthDay(article.generatedAt, lang) ?? '';
  const by = t('wiki.historyMaintenance');
  const entries = wikiEntryCount(article.entryCount, t, lang);
  if (article.ref) return t('wiki.articleUpdatedAt', { day, ref: shortSha(article.ref), by, entries });
  return t('wiki.articleUpdated', { day, by, entries });
}

/** The footnotes under the text, and the entries under them. */
export const WIKI_FOOTNOTES = enT('wiki.footnotes');
export const wikiEntriesCited = (count: number, t: WikiT = activeT()): string =>
  t('wiki.entriesCited', { count });
export const WIKI_ARTICLE_ENTRIES = enT('wiki.articleEntries');
/**
 * What the list under an article is, in mock 13's words: the entries the article is written from —
 * every one its read names (`entryIds`), the cited ones leading their groups.
 */
export const wikiArticleEntriesHint = (count: number, t: WikiT = activeT(), lang: UiLanguage = activeLang()): string =>
  t('wiki.articleEntriesHint', { count: wikiCount(count, lang) });
/** A footnote whose entry the wiki no longer has: the number stays, the card says so. */
export const WIKI_FOOTNOTE_GONE = enT('wiki.footnoteGone');
/** The entry card's last line: what backs it, and the ref its anchor was checked at. */
export function wikiSourcesLine(sources: number, sessions: number, t: WikiT = activeT()): string {
  const parts = [t('wiki.sourceCount', { count: sources })];
  if (sessions > 0) parts.push(t('wiki.sessionCount', { count: sessions }));
  return parts.join(' · ');
}
/** A topic with no article yet, on its own page: why there is no text over its entries. */
export const WIKI_NO_ARTICLE_YET = enT('wiki.noArticleYet');

/** Browse by category. */
export const wikiBrowseSummary = (articles: number, topics: number, entries: number, t: WikiT = activeT(), lang: UiLanguage = activeLang()): string =>
  `${wikiArticleCount(articles, t, lang)} · ${t('wiki.topicCount', { count: topics, formatted: wikiCount(topics, lang) })} · ${wikiEntryCount(entries, t, lang)}`;
export const wikiCategorySummary = (topics: number, articles: number, entries: number, t: WikiT = activeT(), lang: UiLanguage = activeLang()): string =>
  `${t('wiki.topicCount', { count: topics, formatted: wikiCount(topics, lang) })} · ${wikiArticleCount(articles, t, lang)} · ${wikiEntryCount(entries, t, lang)}`;
/** A topic's line in Browse: the entries its article was written from, and its articles. */
export const wikiBrowseTopicLine = (entries: number, articles: number, t: WikiT = activeT(), lang: UiLanguage = activeLang()): string =>
  `${wikiEntryCount(entries, t, lang)} · ${wikiArticleCount(articles, t, lang)}`;
export const wikiArticleCount = (count: number, t: WikiT = activeT(), lang: UiLanguage = activeLang()): string =>
  t('wiki.articleCount', { count, formatted: wikiCount(count, lang) });
export const wikiEntryCount = (count: number, t: WikiT = activeT(), lang: UiLanguage = activeLang()): string =>
  t('wiki.entryCount', { count, formatted: wikiCount(count, lang) });
export const wikiMoreArticles = (count: number, t: WikiT = activeT()): string =>
  t('wiki.moreArticles', { count: String(count) });
export const WIKI_NO_ARTICLES = enT('wiki.noArticles');

/** The A–Z index. */
export const wikiIndexSummary = (count: number, t: WikiT = activeT(), lang: UiLanguage = activeLang()): string =>
  t('wiki.indexSummary', { articles: wikiArticleCount(count, t, lang) });
export const WIKI_TOPIC_OVERVIEW = enT('wiki.topicOverview');

/** A count as the pages print it: `11,689`. */
export function wikiCount(count: number, lang: UiLanguage = activeLang()): string {
  return formatUiNumber(Math.trunc(count), lang);
}

// ── The directory ───────────────────────────────────────────────────────────────────────────────

/** One topic as the directory lists it. */
export interface WikiDirectoryTopic {
  slug: string;
  title: string;
  /** The entries its article was written from; null before it has one. */
  count: number | null;
  /** Its subtopic articles, in order — what opens under it while one of its articles is open. */
  parts: Array<{ part: number; title: string }>;
}

export interface WikiDirectoryGroup {
  key: string;
  title: string;
  topics: WikiDirectoryTopic[];
}

/**
 * The directory's groups: the server's categories in its order, under its titles, each with its topics
 * in the order the server keeps them, and the topics no category was given last, under `Other` — keyed
 * with the empty string, which no category of the server's is. A category with no topic is left out
 * rather than drawn as a heading over nothing.
 */
export function wikiDirectoryGroups(directory: WikiArticleDirectory): WikiDirectoryGroup[] {
  const row = (topic: WikiArticleDirectoryTopic): WikiDirectoryTopic => ({
    slug: topic.slug,
    title: topic.title || topic.slug,
    count: topic.article ? topic.article.entryCount : null,
    parts: topic.parts.map((part) => ({ part: part.part, title: part.title })),
  });
  const groups: WikiDirectoryGroup[] = directory.categories
    .filter((category) => category.topics.length > 0)
    .map((category) => ({ key: category.key, title: category.title, topics: category.topics.map(row) }));
  if (directory.uncategorized.length > 0) {
    groups.push({ key: '', title: activeT()('wiki.otherTopics'), topics: directory.uncategorized.map(row) });
  }
  return groups;
}

// ── Browse by category ──────────────────────────────────────────────────────────────────────────

export interface WikiBrowseTopic {
  slug: string;
  title: string;
  description: string | null;
  /** Entries its article was written from, and how many articles it has (its own and its parts). */
  entries: number;
  articles: number;
  parts: WikiArticlePartRef[];
  hasArticle: boolean;
}

export interface WikiBrowseCategory {
  key: string;
  title: string;
  topics: number;
  articles: number;
  entries: number;
  rows: WikiBrowseTopic[];
}

/** The subtopic articles a topic shows before `N more`, on the desktop's two columns and the phone's list. */
export const WIKI_BROWSE_SHOWN = 8;
export const WIKI_BROWSE_SHOWN_PHONE = 5;

/** Browse by category: every group of the directory, with its topics' counts summed. */
export function wikiBrowseCategories(directory: WikiArticleDirectory): WikiBrowseCategory[] {
  const byGroup = wikiDirectoryGroups(directory);
  const topics = new Map(
    [...directory.categories.flatMap((category) => category.topics), ...directory.uncategorized].map((topic) => [topic.slug, topic]),
  );
  return byGroup.map((group) => {
    const rows = group.topics.map((row): WikiBrowseTopic => {
      const topic = topics.get(row.slug)!;
      return {
        slug: topic.slug,
        title: row.title,
        description: topic.description,
        entries: topic.article?.entryCount ?? 0,
        articles: (topic.article ? 1 : 0) + topic.parts.length,
        parts: topic.parts,
        hasArticle: topic.article !== null,
      };
    });
    return {
      key: group.key,
      title: group.title,
      topics: rows.length,
      articles: rows.reduce((sum, row) => sum + row.articles, 0),
      entries: rows.reduce((sum, row) => sum + row.entries, 0),
      rows,
    };
  });
}

/** The whole space's line under Browse's title. */
export function wikiBrowseTotals(categories: readonly WikiBrowseCategory[]): { articles: number; topics: number; entries: number } {
  return {
    articles: categories.reduce((sum, category) => sum + category.articles, 0),
    topics: categories.reduce((sum, category) => sum + category.topics, 0),
    entries: categories.reduce((sum, category) => sum + category.entries, 0),
  };
}

// ── The A–Z index ───────────────────────────────────────────────────────────────────────────────

/** The letter bar's letters, in its order: A to Z, then `#` for a title no letter starts. */
export const WIKI_INDEX_LETTERS: readonly string[] = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ', '#'];

/**
 * Chinese titles sort and group by pinyin (mock 15 ④): the collation every modern browser carries,
 * and a Han character's initial read off where it falls in it. `PINYIN_BOUNDARIES[i]` is the first
 * character, in this collation, of the syllables `PINYIN_LETTERS[i]` starts (pinyin has no I, U or V
 * initial). Derived from the whole CJK block against iOS's `mandarinToLatin`, which is what the
 * native index reads the same initials with: the two agree on every character the demo's 11,689
 * titles start with, and differ only on rarely-used ones. The string most pages quote for this —
 * `阿八嚓…` — no longer fits current ICU data: its `痳` and `扨` file 六 under M and 入 under S.
 */
const PINYIN_LETTERS = 'ABCDEFGHJKLMNOPQRSTWXYZ';
const PINYIN_BOUNDARIES = '阿丷嚓咑妸发旮哈丌咔垃呣拏喔妑七呥仨他屲夕丫帀';
/** The CJK ideograph blocks — the same ranges `WikiArticleLogic.isHan` reads on iOS. */
const HAN = /^[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\u{20000}-\u{2FFFF}]$/u;
const LATIN = /^[A-Za-z]$/u;

let collator: Intl.Collator | null = null;
/** The index's order: Chinese by pinyin, Latin letters after the Chinese of the same letter. */
export function wikiPinyinCollator(): Intl.Collator {
  collator ??= new Intl.Collator('zh-u-co-pinyin');
  return collator;
}

/** The index letter a title is filed under: its first letter, a Chinese first character's pinyin initial, or `#`. */
export function wikiIndexInitial(title: string): string {
  const first = [...title.trim()][0] ?? '';
  if (LATIN.test(first)) return first.toUpperCase();
  if (!HAN.test(first)) return '#';
  const compare = wikiPinyinCollator().compare;
  let letter = '#';
  for (let i = 0; i < PINYIN_BOUNDARIES.length; i += 1) {
    if (compare(first, PINYIN_BOUNDARIES[i]) < 0) break;
    letter = PINYIN_LETTERS[i];
  }
  return letter;
}

export type WikiIndexItem = WikiArticleIndex['items'][number];

export interface WikiIndexGroup {
  letter: string;
  items: WikiIndexItem[];
}

/** Every article of the index under its letter, the letters in the bar's order, each group A to Z by pinyin. */
export function wikiIndexGroups(items: readonly WikiIndexItem[]): WikiIndexGroup[] {
  const compare = wikiPinyinCollator().compare;
  const sorted = [...items].sort(
    (a, b) =>
      compare(a.title, b.title)
      || (a.topic.slug < b.topic.slug ? -1 : a.topic.slug > b.topic.slug ? 1 : 0)
      || a.part - b.part,
  );
  const byLetter = new Map<string, WikiIndexItem[]>();
  for (const item of sorted) {
    const letter = wikiIndexInitial(item.title);
    byLetter.set(letter, [...(byLetter.get(letter) ?? []), item]);
  }
  return WIKI_INDEX_LETTERS.filter((letter) => byLetter.has(letter)).map((letter) => ({ letter, items: byLetter.get(letter)! }));
}

/** An index row's second line: its topic and entries, or `Topic overview` for a topic's own article (part 0). */
export function wikiIndexMeta(item: WikiIndexItem, t: WikiT = activeT(), lang: UiLanguage = activeLang()): string {
  if (item.part === 0) return t('wiki.topicOverview');
  return `${item.topic.title} · ${wikiEntryCount(item.entryCount, t, lang)}`;
}

// ── One article ─────────────────────────────────────────────────────────────────────────────────

/** A footnote marker as the text carries it: `[7]`. */
export const wikiNoteLabel = (n: number): string => `[${n}]`;

/** A run of a sentence: plain words, inline code, or strong words. */
export interface WikiSentenceSegment {
  kind: 'text' | 'code' | 'strong';
  text: string;
}

/**
 * A sentence as its runs. The writer's Markdown survives the server's validation inside a sentence
 * (`validateArticlePart` splits and strips markers, it does not render), so the two marks a model
 * writes inside prose — backticked code and `**strong**` words — are read here and nothing else is:
 * an unpaired backtick or asterisk stays the character it is.
 */
export function wikiSentenceSegments(text: string): WikiSentenceSegment[] {
  const segments: WikiSentenceSegment[] = [];
  const push = (kind: WikiSentenceSegment['kind'], value: string) => {
    if (value === '') return;
    const last = segments[segments.length - 1];
    if (last && last.kind === kind && kind === 'text') last.text += value;
    else segments.push({ kind, text: value });
  };
  let at = 0;
  while (at < text.length) {
    if (text[at] === '`') {
      const end = text.indexOf('`', at + 1);
      if (end > at + 1) {
        push('code', text.slice(at + 1, end));
        at = end + 1;
        continue;
      }
    }
    if (text.startsWith('**', at)) {
      const end = text.indexOf('**', at + 2);
      if (end > at + 2) {
        push('strong', text.slice(at + 2, end));
        at = end + 2;
        continue;
      }
    }
    push('text', text[at]);
    at += 1;
  }
  return segments;
}

const FULL_WIDTH: Readonly<Record<string, string>> = { ',': '，', ':': '：', ';': '；' };

/**
 * A run of prose with the half-width , : ; that touch a Chinese character, or the quote closing one, written full
 * width, a space after one going with it. Models mix the two inside one document, and a half-width comma sets a
 * Chinese sentence too tight. Only what the reader sees: a footnote's quote is checked against what was stored.
 * English, numbers and code touch no Chinese, and the sentence's code is not a run of prose.
 */
export const wikiProsePunctuation = (text: string): string =>
  text.replace(/(?<=\p{Script=Han}[”’」』）]?)[,:;] ?|[,:;] ?(?=\p{Script=Han})/gu, (mark) => FULL_WIDTH[mark[0]]);

/** A title in a row too small to draw its marks: its code and strong words as plain words. */
export const wikiPlainWords = (text: string): string =>
  wikiSentenceSegments(text)
    .map((segment) => (segment.kind === 'code' ? segment.text : wikiProsePunctuation(segment.text)))
    .join('');

/** What parts a sentence from the next, as the server's `docLead` joins them: a space after a Latin stop, none after a full-width one. */
export const wikiSentenceGap = (text: string): string => (/[。！？][」』"”’）)]*$/u.test(text) ? '' : ' ');

/** The kinds an article's tags count, in the registry's order, and what each count is called. */
const KIND_COUNT_KEYS: Record<WikiEntryKind, 'wiki.kindCountPrinciple' | 'wiki.kindCountConvention' | 'wiki.kindCountDecision' | 'wiki.kindCountPitfall' | 'wiki.kindCountRecipe' | 'wiki.kindCountConcept' | 'wiki.kindCountAssumption'> = {
  principle: 'wiki.kindCountPrinciple',
  convention: 'wiki.kindCountConvention',
  decision: 'wiki.kindCountDecision',
  pitfall: 'wiki.kindCountPitfall',
  recipe: 'wiki.kindCountRecipe',
  concept: 'wiki.kindCountConcept',
  assumption: 'wiki.kindCountAssumption',
};

/** The tags after the category and the topic: how many entries of each kind the list under the article holds. */
export function wikiArticleKindTags(
  entries: ReadonlyArray<Pick<WikiEntry, 'kind'>>,
  t: WikiT = activeT(),
  lang: UiLanguage = activeLang(),
): string[] {
  return (Object.keys(KIND_COUNT_KEYS) as WikiEntryKind[]).flatMap((kind) => {
    const count = entries.filter((entry) => entry.kind === kind).length;
    if (count === 0) return [];
    return [t(KIND_COUNT_KEYS[kind], { count, formatted: wikiCount(count, lang) })];
  });
}

/**
 * The groups under an article: the topic page's kind groups (`WIKI_TOPIC_GROUPS`), each leading with
 * the entries this article cites, in footnote order, then the rest newest first — so what a reader
 * just followed a footnote to is the first thing its group shows (mock 14 ④).
 */
export function wikiArticleGroups(
  entries: readonly WikiEntry[],
  cited: readonly string[],
  t: WikiT = activeT(),
): Array<{ title: string; note: string; entries: WikiEntry[] }> {
  const rank = new Map(cited.map((id, i) => [id, i]));
  return wikiTopicGroups(t).map((group) => {
    const held = entries.filter((entry) => group.kinds.includes(entry.kind as never));
    const first = held.filter((entry) => rank.has(entry.id)).sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
    const rest = held.filter((entry) => !rank.has(entry.id)).sort(byChangedAtDesc);
    return { title: group.title, note: group.note, entries: [...first, ...rest] };
  }).filter((group) => group.entries.length > 0);
}

/** How many sources back an entry, and how many sessions they are from (a turn cited from its session). */
export function wikiSourceCounts(sources: readonly Pick<WikiSource, 'kind' | 'ref' | 'locator'>[]): { sources: number; sessions: number } {
  const sessions = new Set(
    sources.filter((source) => source.kind === 'turn' && typeof source.locator?.turnId === 'string').map((source) => source.ref),
  );
  return { sources: sources.length, sessions: sessions.size };
}

/** The sections of an article's page, top to bottom — the web phone's order, and the one iOS draws. */
export const WIKI_ARTICLE_SECTIONS = ['crumb', 'title', 'tags', 'updated', 'body', 'footnotes', 'entries'] as const;
