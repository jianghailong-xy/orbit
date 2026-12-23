import { Prisma } from '@prisma/client';
import { WIKI_LIMITS, type WikiDocSearch, type WikiDocSearchHit } from '@orbit/shared';
import type { PrismaService } from '../prisma/prisma.service';
import { stripEmphasis, type NormalizedSearchQuery } from '../sessions/search-query';

/**
 * The owner's search over the documents of a wiki (contract `docs.reads.search`, design
 * docs/wiki-page-search-design.md): what `GET /api/wiki/search?include=docs` answers beside the entries.
 *
 * A HIT IS A WRITTEN SECTION OF THE CONFIRMED PLAN. It matches when its document's title, its own title
 * and its live sentences together hold every word. Withdrawn sentences are neither matched nor shown.
 * Tainted and unsourced ones are: this is the owner, who reads them on the page, and the rule that
 * withholds them from a wiki chat (wiki-chat-read.ts) is about an agent.
 *
 * There is no index on the text. A section's sentences are reached through their (section_id, position)
 * key, so a search reads the owner's own documents and nothing else; the design records what that costs.
 */

/** How many characters of a sentence a hit shows, and how many of them come before the first match. */
const SNIPPET_CHARS = 160;
const SNIPPET_LEAD = 50;

/** One written section, as the query found it. `mask` has a bit for each term its sentences hold. */
export interface SectionRow {
  spaceSlug: string;
  docSlug: string;
  docTitle: string;
  sectionKey: string;
  sectionTitle: string;
  mask: number;
  /** The most terms any one sentence holds. */
  best: number;
  /** Whether a sentence holds the query as it was typed. */
  phrase: boolean;
  sentenceId: string | null;
}

const fold = (text: string): string => stripEmphasis(text).toLowerCase();

/** Which terms a title holds, as the bits the query uses for sentences. */
function titleMask(title: string, terms: readonly (readonly string[])[]): number {
  const text = fold(title);
  return terms.reduce((mask, term, i) => (term.some((word) => text.includes(word)) ? mask | (1 << i) : mask), 0);
}

/**
 * The sections that match, best first. Rows arrive in the plan's order, which breaks every tie.
 *
 * A document whose title holds every word would put all its sections first, so only its best one takes
 * that place. The others stand on what they say themselves, and go when they hold none of the words.
 */
export function rankSections(rows: readonly SectionRow[], terms: readonly (readonly string[])[]): SectionRow[] {
  const all = (1 << terms.length) - 1;
  const ranked: Array<{ row: SectionRow; tier: number }> = [];
  /** The best section so far of each document whose title holds every word, by where it is in `ranked`. */
  const lifted = new Map<string, { at: number; tier: number }>();
  for (const row of rows) {
    const inDoc = titleMask(row.docTitle, terms);
    const inSection = titleMask(row.sectionTitle, terms);
    if ((inDoc | inSection | row.mask) !== all) continue;
    const own = (inSection | row.mask) !== 0;
    const tier = inSection === all ? 1 : row.phrase ? 2 : row.best === terms.length ? 3 : own ? 4 : 5;
    if (inDoc === all) {
      const doc = `${row.spaceSlug}/${row.docSlug}`;
      const held = lifted.get(doc);
      if (!held || tier < held.tier) lifted.set(doc, { at: ranked.length, tier });
    }
    ranked.push({ row, tier });
  }
  for (const { at } of lifted.values()) ranked[at].tier = 0;
  return ranked
    .filter(({ tier }) => tier < 5)
    .sort((a, b) => a.tier - b.tier)
    .map(({ row }) => row);
}

/** The part of a sentence around the first match, without its emphasis marks. */
export function docSnippet(text: string, phrase: string, words: readonly string[]): string {
  const chars = [...stripEmphasis(text)];
  if (chars.length <= SNIPPET_CHARS) return chars.join('');
  const plain = chars.join('').toLowerCase();
  const whole = plain.indexOf(phrase);
  const found = whole >= 0 ? whole : Math.min(...words.map((word) => plain.indexOf(word)).filter((at) => at >= 0));
  const match = Number.isFinite(found) ? [...plain.slice(0, found)].length : 0;
  let start = Math.min(Math.max(0, match - SNIPPET_LEAD), chars.length - SNIPPET_CHARS);
  let end = start + SNIPPET_CHARS;
  // Not through the middle of a word, where the text has spaces near enough to say where one ends.
  if (start > 0) {
    const space = chars.indexOf(' ', start);
    if (space >= 0 && space < match) start = space + 1;
  }
  if (end < chars.length) {
    const space = chars.lastIndexOf(' ', end);
    if (space > end - 20 && space > match + phrase.length) end = space;
  }
  return `${start > 0 ? '…' : ''}${chars.slice(start, end).join('')}${end < chars.length ? '…' : ''}`;
}

/** Search the documents of one of the owner's wikis, or of all of them in use when `spaceId` is null. */
export async function searchWikiDocs(
  prisma: PrismaService,
  request: { ownerId: string; spaceId: string | null },
  norm: NormalizedSearchQuery,
): Promise<WikiDocSearch> {
  const phrase = norm.raw.toLowerCase();
  const terms = (norm.terms.length > 0 ? norm.terms : [[phrase]]).map((term) => term.map((word) => word.toLowerCase()));
  const words = [...new Set(terms.flat())];

  const bits = Prisma.join(
    terms.map((term, i) => {
      const held = Prisma.join(term.map((word) => Prisma.sql`strpos(b."body", ${word}) > 0`), ' OR ');
      return Prisma.sql`CASE WHEN ${held} THEN ${1 << i}::int ELSE 0 END`;
    }),
    ' + ',
  );
  const rows = await prisma.$queryRaw<SectionRow[]>(Prisma.sql`
    SELECT sp."slug" AS "spaceSlug", pd."slug" AS "docSlug", pd."title" AS "docTitle",
           ps."key" AS "sectionKey", ps."title" AS "sectionTitle",
           coalesce(m."mask", 0) AS "mask", coalesce(m."best", 0) AS "best",
           coalesce(m."phrase", false) AS "phrase", m."sentenceId"
      FROM "wiki_plan" p
      JOIN "wiki_space" sp ON sp."id" = p."space_id" AND sp."deleted_at" IS NULL
      JOIN "wiki_plan_doc" pd ON pd."plan_id" = p."id"
      JOIN "wiki_plan_section" ps ON ps."doc_id" = pd."id"
      JOIN "wiki_doc" d ON d."space_id" = p."space_id" AND d."slug" = pd."slug"
      JOIN "wiki_doc_section" s ON s."doc_id" = d."id" AND s."key" = ps."key"
      CROSS JOIN LATERAL (
        SELECT bit_or(h."mask") AS "mask", max(h."held") AS "best", bool_or(h."phrase") AS "phrase",
               (array_agg(h."id" ORDER BY h."phrase" DESC, h."held" DESC, h."position"))[1]::text AS "sentenceId"
          FROM (
            SELECT w."id", w."position", w."mask", w."phrase",
                   length(replace(w."mask"::bit(8)::text, '0', '')) AS "held"
              FROM (
                SELECT b."id", b."position", ${bits} AS "mask", strpos(b."body", ${phrase}) > 0 AS "phrase"
                  FROM (
                    SELECT t."id", t."position", lower(replace(replace(t."text", '*', ''), '\`', '')) AS "body"
                      FROM "wiki_doc_sentence" t
                     WHERE t."section_id" = s."id" AND t."withdrawn_at" IS NULL
                    OFFSET 0
                  ) b
                OFFSET 0
              ) w
             WHERE w."mask" <> 0
          ) h
      ) m
     WHERE p."owner_id" = ${request.ownerId}::uuid AND p."status" = 'confirmed'
       ${request.spaceId ? Prisma.sql`AND p."space_id" = ${request.spaceId}::uuid` : Prisma.empty}
     ORDER BY sp."created_at", sp."id", pd."position", ps."position"`);

  const ranked = rankSections(rows, terms);
  const shown = ranked.slice(0, WIKI_LIMITS.docSearchMax);
  const ids = shown.flatMap((row) => (row.sentenceId ? [row.sentenceId] : []));
  const sentences = await prisma.wikiDocSentence.findMany({ where: { id: { in: ids } }, select: { id: true, text: true } });
  const textOf = new Map(sentences.map((sentence) => [sentence.id, sentence.text]));
  return {
    searched: true,
    total: ranked.length,
    words,
    hits: shown.map((row): WikiDocSearchHit => {
      const text = row.sentenceId ? textOf.get(row.sentenceId) : undefined;
      return {
        spaceSlug: row.spaceSlug,
        docSlug: row.docSlug,
        docTitle: row.docTitle,
        sectionKey: row.sectionKey,
        sectionTitle: row.sectionTitle,
        snippet: text === undefined ? null : docSnippet(text, phrase, words),
      };
    }),
  };
}
