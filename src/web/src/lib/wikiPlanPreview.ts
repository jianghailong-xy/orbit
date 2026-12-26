import {
  formatUiNumber,
  WIKI_CHAT_COPY,
  wikiChatPlanFieldText,
  wikiDocSentenceDiff,
  wikiPlanFieldsId,
  wikiPlanMoveId,
  wikiPlanSectionId,
  type UiLanguage,
  type WikiChatPlanChangeView,
  type WikiChatPlanField,
  type WikiDocSentenceRow,
  type WikiPlanDocInput,
  type WikiPlanSectionKind,
  type WikiPlanVersion,
} from '@orbit/shared';
import { currentLanguage, currentTranslator, type Translator } from './localeState';

type WikiT = Translator['t'];
const activeT = (): WikiT => currentTranslator().t;
const activeLang = (): UiLanguage => currentLanguage();

/**
 * A plan card's change laid over the version it was drafted on (board docs/mocks/wiki-plan-change-diff ② ③ ④): each
 * document it changes, whole and in its new order — every section added, removed, changed or kept, with where it was —
 * its own fields before and after, and the stops Next steps through and Keep / Drop decide. The card's `change.draft`
 * is the change; the version is read from the plan's own route. Pure: the card and Preview in wiki draw the same rows.
 */

export type WikiPlanPreviewRowKind = 'added' | 'removed' | 'changed' | 'same';

export interface WikiPlanPreviewRow {
  kind: WikiPlanPreviewRowKind;
  key: string;
  /** Its place once the change is in; null for a removed section. */
  number: number | null;
  /** Its place in the version the card was drafted on; null for an added one. */
  was: number | null;
  title: string;
  titleBefore: string | null;
  sectionKind: WikiPlanSectionKind | string;
  length: number;
  lengthBefore: number | null;
  covers: string;
  coversBefore: string | null;
  /** A changed section's fields that change. */
  fields: WikiChatPlanField[];
  /** A section moved in from, or out to, another document of the card: that document's number and the section's place. */
  movedFrom: string | null;
  movedTo: string | null;
  /** The change it belongs to (`wikiPlanChangeIds`), null for a kept one. */
  id: string | null;
  /** The stop Next lands on for it, null for a kept one. */
  stop: number | null;
}

export interface WikiPlanPreviewField {
  field: WikiChatPlanField;
  label: string;
  /** A text field's words, or a list's items. */
  before: string | string[];
  after: string | string[];
}

export interface WikiPlanPreviewDoc {
  slug: string;
  number: string;
  title: string;
  added: boolean;
  fields: WikiPlanPreviewField[];
  /** The stop of its fields, null when they do not change. */
  fieldsStop: number | null;
  rows: WikiPlanPreviewRow[];
  sectionsBefore: number;
  sectionsAfter: number;
}

export interface WikiPlanPreviewStop {
  /** The changes a Keep or a Drop at this stop decides: a run of added sections is one stop. */
  ids: string[];
  doc: string;
  /** Where the page scrolls to (`wikiPlanPreviewAnchor`). */
  anchor: string;
  label: string;
}

export interface WikiPlanPreview {
  docs: WikiPlanPreviewDoc[];
  stops: WikiPlanPreviewStop[];
  /**
   * Sections added, removed and changed, not counting the ones moved between the card's documents, which `moved`
   * counts once each; documents' fields, and their names (`fieldNames`, in the order the documents name them); the
   * categories the change opens.
   */
  counts: { added: number; removed: number; changed: number; moved: number; renumbered: number; fields: number; categories: number };
  fieldNames: WikiChatPlanField[];
}

type BaseDoc = WikiPlanVersion['docs'][number];
type DraftDoc = WikiPlanDocInput;

export const wikiPlanPreviewAnchor = (slug: string, what: string): string => `wk-pv-${slug}-${what}`;

const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

function fieldValue(
  doc: BaseDoc | DraftDoc,
  field: WikiChatPlanField,
  categories: ReadonlyArray<{ key: string; title: string }>,
  t: WikiT = activeT(),
  lang: UiLanguage = activeLang(),
): string | string[] {
  switch (field) {
    case 'audience':
      return doc.audience;
    case 'scopeIn':
      return doc.scopeIn;
    case 'scopeOut':
      return doc.scopeOut.map((one) => one.text);
    case 'length':
      return t('wiki.previewLengthChars', {
        min: formatUiNumber(doc.length.min, lang),
        max: formatUiNumber(doc.length.max, lang),
      });
    case 'category':
      return categories.find((one) => one.key === doc.category)?.title ?? doc.category;
    default: {
      const value = (doc as unknown as Record<string, unknown>)[field];
      return typeof value === 'string' ? value : JSON.stringify(value ?? '');
    }
  }
}

/** What the plan fields are called on the page (contract `chat.copy.planFields`, capitalised). */
export function wikiPlanFieldLabel(field: WikiChatPlanField, t: WikiT = activeT()): string {
  const words = field in WIKI_CHAT_COPY.planFields ? wikiChatPlanFieldText(field, t) : field;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function wikiPlanPreview(
  base: WikiPlanVersion,
  change: WikiChatPlanChangeView,
  t: WikiT = activeT(),
  lang: UiLanguage = activeLang(),
): WikiPlanPreview | null {
  const draft = change.draft;
  if (!draft) return null;
  const categories = [...base.categories, ...draft.categories];
  const stops: WikiPlanPreviewStop[] = [];
  const counts = { added: 0, removed: 0, changed: 0, moved: change.moves.length, renumbered: 0, fields: 0, categories: draft.categories.length };
  const fieldNames: WikiChatPlanField[] = [];
  const moveStops = new Map<string, number>();
  const docs = change.docs.map((view): WikiPlanPreviewDoc => {
    const next = draft.docs.find((doc) => doc.slug === view.slug)!;
    const before = base.docs.find((doc) => doc.slug === view.slug) ?? null;
    const edits = new Map(view.sections.map((one) => [one.key, one]));
    const rows: WikiPlanPreviewRow[] = next.sections.map((section, i) => {
      const key = section.key ?? `s${i + 1}`;
      const at = before ? before.sections.findIndex((one) => one.key === key) : -1;
      const was = at >= 0 ? before!.sections[at]! : null;
      const arrived = change.moves.find((move) => move.to.doc === view.slug && move.to.key === key) ?? null;
      const edit = edits.get(key);
      const kind: WikiPlanPreviewRowKind = arrived || !was ? 'added' : edit?.edit === 'changed' ? 'changed' : 'same';
      return {
        kind,
        key,
        number: i + 1,
        was: was ? at + 1 : null,
        title: section.title,
        titleBefore: was && was.title !== section.title ? was.title : null,
        sectionKind: section.kind,
        length: section.length,
        lengthBefore: was && was.length !== section.length ? was.length : null,
        covers: section.covers,
        coversBefore: was && !sameValue(was.covers, section.covers) ? was.covers : null,
        fields: edit?.edit === 'changed' ? edit.fields : [],
        movedFrom: arrived ? `${arrived.from.number} §${arrived.from.section}` : null,
        movedTo: null,
        id: arrived ? wikiPlanMoveId(arrived.from.doc, arrived.from.key) : kind === 'same' ? null : wikiPlanSectionId(view.slug, key),
        stop: null,
      };
    });
    // A removed section stands where it stood: after the nearest section before it that the document still has.
    if (before) {
      before.sections.forEach((was, i) => {
        if (next.sections.some((one) => one.key === was.key)) return;
        const left = change.moves.find((move) => move.from.doc === view.slug && move.from.key === was.key) ?? null;
        let at = 0;
        for (let j = i - 1; j >= 0; j -= 1) {
          const k = rows.findIndex((row) => row.kind !== 'removed' && row.key === before.sections[j]!.key);
          if (k >= 0) {
            at = k + 1;
            while (rows[at]?.kind === 'removed') at += 1;
            break;
          }
        }
        rows.splice(at, 0, {
          kind: 'removed',
          key: was.key,
          number: null,
          was: i + 1,
          title: was.title,
          titleBefore: null,
          sectionKind: was.kind,
          length: was.length,
          lengthBefore: null,
          covers: was.covers,
          coversBefore: null,
          fields: [],
          movedFrom: null,
          movedTo: left ? `${left.to.number} §${left.to.section}` : null,
          id: left ? wikiPlanMoveId(view.slug, was.key) : wikiPlanSectionId(view.slug, was.key),
          stop: null,
        });
      });
    }
    const fields = before
      ? view.fields.map((field) => ({ field, label: wikiPlanFieldLabel(field, t), before: fieldValue(before, field, categories, t, lang), after: fieldValue(next, field, categories, t, lang) }))
      : [];
    let fieldsStop: number | null = null;
    if (fields.length > 0) {
      fieldsStop = stops.length;
      counts.fields += fields.length;
      for (const one of fields) if (!fieldNames.includes(one.field)) fieldNames.push(one.field);
      stops.push({ ids: [wikiPlanFieldsId(view.slug)], doc: view.slug, anchor: wikiPlanPreviewAnchor(view.slug, 'fields'), label: t('wiki.previewStopFields', { number: view.number }) });
    }
    rows.forEach((row, i) => {
      if (row.was !== null && row.number !== null && row.was !== row.number) counts.renumbered += 1;
      if (row.kind === 'same') return;
      if (row.kind === 'added') counts.added += row.movedFrom ? 0 : 1;
      if (row.kind === 'removed') counts.removed += row.movedTo ? 0 : 1;
      if (row.kind === 'changed') counts.changed += 1;
      if (row.movedFrom || row.movedTo) {
        const known = moveStops.get(row.id!);
        if (known !== undefined) {
          row.stop = known;
          return;
        }
        moveStops.set(row.id!, stops.length);
      }
      // A run of added sections is one stop.
      const prev = rows[i - 1];
      if (row.kind === 'added' && !row.movedFrom && prev?.kind === 'added' && !prev.movedFrom && prev.stop !== null) {
        row.stop = prev.stop;
        const stop = stops[prev.stop]!;
        stop.ids.push(row.id!);
        const start = stop.label.split('§')[1]!.split(/[–\s]/u)[0]!;
        stop.label = t('wiki.previewStopAddedRange', { number: view.number, start, end: String(row.number) });
        return;
      }
      row.stop = stops.length;
      const label = row.kind === 'removed'
        ? t('wiki.previewStopRemoved', { number: view.number, section: String(row.was) })
        : row.kind === 'added'
          ? t('wiki.previewStopAdded', { number: view.number, section: String(row.number) })
          : t('wiki.previewStopChanged', { number: view.number, section: String(row.number) });
      stops.push({ ids: [row.id!], doc: view.slug, anchor: wikiPlanPreviewAnchor(view.slug, row.key + (row.kind === 'removed' ? '-was' : '')), label });
    });
    return {
      slug: view.slug,
      number: view.number,
      title: next.title,
      added: view.added,
      fields,
      fieldsStop,
      rows,
      sectionsBefore: before?.sections.length ?? 0,
      sectionsAfter: next.sections.length,
    };
  });
  return { docs, stops, counts, fieldNames };
}

/** A document's rows as drawn: runs of two or more kept sections fold into one line that says where they were. */
export type WikiPlanPreviewBlock = { row: WikiPlanPreviewRow } | { fold: WikiPlanPreviewRow[] };

export function wikiPlanPreviewBlocks(rows: readonly WikiPlanPreviewRow[]): WikiPlanPreviewBlock[] {
  const blocks: WikiPlanPreviewBlock[] = [];
  let run: WikiPlanPreviewRow[] = [];
  const flush = () => {
    if (run.length >= 2) blocks.push({ fold: run });
    else for (const row of run) blocks.push({ row });
    run = [];
  };
  for (const row of rows) {
    if (row.kind === 'same') run.push(row);
    else {
      flush();
      blocks.push({ row });
    }
  }
  flush();
  return blocks;
}

/** A fold's line: "3 unchanged, were §3–§5", or "2 unchanged" when none moved. */
export function wikiPlanFoldLine(rows: readonly WikiPlanPreviewRow[], t: WikiT = activeT()): string {
  const moved = rows.some((row) => row.was !== row.number);
  const first = rows[0]!;
  const last = rows[rows.length - 1]!;
  const n = rows.length;
  if (!moved) return t('wiki.previewFoldUnchanged', { count: String(n) });
  return n === 1
    ? t('wiki.previewFoldWasOne', { was: String(first.was) })
    : t('wiki.previewFoldWasRange', { count: String(n), first: String(first.was), last: String(last.was) });
}

/** The fold's place: "§10–12". */
export function wikiPlanFoldPlace(rows: readonly WikiPlanPreviewRow[]): string {
  const first = rows[0]!;
  const last = rows[rows.length - 1]!;
  return rows.length === 1 ? `§${first.number}` : `§${first.number}–${last.number}`;
}

/** A covers or question rewritten, sentence by sentence (the comparison See changes draws), kept sentences included. */
export function wikiPlanTextDiff(before: string, after: string): WikiDocSentenceRow[] {
  // An ASCII stop ends a sentence only before a space: "session.status" is one name.
  const split = (text: string) => text.split(/(?<=[。！？；])\s*|(?<=[.!?;])\s+/u).filter((one) => one.trim().length > 0);
  return wikiDocSentenceDiff(split(before), split(after)).rows;
}

/** A list field's items: each kept, removed or added, in the new order with the removed ones where they stood. */
export function wikiPlanListDiff(before: readonly string[], after: readonly string[]): WikiDocSentenceRow[] {
  return wikiDocSentenceDiff(before, after).rows;
}

export type WikiPlanChipTone = 'add' | 'rem' | 'chg' | 'mv' | 'doc';

/**
 * The counts the card wears (board wiki-plan-change-diff 04 ①): "+1 document", "+1 category", "+8 sections",
 * "−1 section", "~3 changed", "3 moved", and the documents' own fields by name in a neutral chip ("Document title ·
 * category", three at most, then "+2"). Renumbering is left off: it follows from the others, and the preview says
 * each section's "was §N". A moved section is neither removed nor added: it goes on with its words, elsewhere.
 */
export function wikiPlanPreviewChips(
  preview: Pick<WikiPlanPreview, 'docs' | 'counts' | 'fieldNames'>,
  t: WikiT = activeT(),
): Array<{ tone: WikiPlanChipTone; text: string }> {
  const { counts } = preview;
  const chips: Array<{ tone: WikiPlanChipTone; text: string }> = [];
  const docs = preview.docs.filter((doc) => doc.added).length;
  if (docs > 0) chips.push({ tone: 'add', text: t('wiki.previewChipAddDocs', { count: docs }) });
  if (counts.categories > 0) chips.push({ tone: 'add', text: t('wiki.previewChipAddCats', { count: counts.categories }) });
  if (counts.added > 0) chips.push({ tone: 'add', text: t('wiki.previewChipAddSections', { count: counts.added }) });
  if (counts.removed > 0) chips.push({ tone: 'rem', text: t('wiki.previewChipRemSections', { count: counts.removed }) });
  if (counts.changed > 0) chips.push({ tone: 'chg', text: t('wiki.previewChipChanged', { count: String(counts.changed) }) });
  if (counts.moved > 0) chips.push({ tone: 'mv', text: t('wiki.previewChipMoved', { count: String(counts.moved) }) });
  if (preview.fieldNames.length > 0) {
    const words = preview.fieldNames.map((field) => (field in WIKI_CHAT_COPY.planFields ? wikiChatPlanFieldText(field, t) : field));
    const more = words.length > 3 ? ` +${words.length - 3}` : '';
    chips.push({ tone: 'doc', text: t('wiki.previewChipDocFields', { fields: `${words.slice(0, 3).join(' · ')}${more}` }) });
  }
  return chips;
}

/** The most ticks a document's change map draws; a longer document's sections share ticks. */
export const WIKI_PLAN_MAP_TICKS = 40;

/** A tick of a change map: a section's kind, or moved — out of or into another document of the card. */
export type WikiPlanTick = WikiPlanPreviewRowKind | 'moved';

const tickOf = (row: WikiPlanPreviewRow): WikiPlanTick => (row.movedFrom || row.movedTo ? 'moved' : row.kind);

/**
 * A document's change map on the card (board wiki-plan-change-diff 04 ① b): a tick per section in the change's order,
 * removed ones where they stood. Past `max` sections, runs of them share a tick, which wears the most telling kind of
 * its sections: removed first, then added, changed and moved, so the change that loses words is never hidden.
 */
export function wikiPlanMapTicks(rows: readonly WikiPlanPreviewRow[], max = WIKI_PLAN_MAP_TICKS): WikiPlanTick[] {
  if (rows.length <= max) return rows.map(tickOf);
  const rank: WikiPlanTick[] = ['removed', 'added', 'changed', 'moved', 'same'];
  return Array.from({ length: max }, (_, i) => {
    const run = rows.slice(Math.floor((i * rows.length) / max), Math.floor(((i + 1) * rows.length) / max)).map(tickOf);
    return rank.find((kind) => run.includes(kind)) ?? 'same';
  });
}

/** "§2–9", "§13 and §15", "§1, §4 and §6–7": places, runs of consecutive ones joined. */
function placesOf(numbers: readonly number[], t: WikiT): string {
  const runs: string[] = [];
  for (let i = 0; i < numbers.length; ) {
    let j = i;
    while (j + 1 < numbers.length && numbers[j + 1] === numbers[j]! + 1) j += 1;
    runs.push(j > i ? `§${numbers[i]}–${numbers[j]}` : `§${numbers[i]}`);
    i = j + 1;
  }
  return runs.length < 2 ? runs.join('') : t('wiki.listJoinAnd', { head: runs.slice(0, -1).join(', '), tail: runs[runs.length - 1]! });
}

/** The change map in words, for its title and a screen reader: "§2–9 added, §13 and §15 changed, 1 removed, 3 moved". */
export function wikiPlanMapWords(rows: readonly WikiPlanPreviewRow[], t: WikiT = activeT()): string {
  const parts: string[] = [];
  const at = (kind: WikiPlanTick) => rows.filter((row) => tickOf(row) === kind && row.number !== null).map((row) => row.number!);
  if (at('added').length > 0) parts.push(t('wiki.previewMapAdded', { places: placesOf(at('added'), t) }));
  if (at('changed').length > 0) parts.push(t('wiki.previewMapChanged', { places: placesOf(at('changed'), t) }));
  const removed = rows.filter((row) => tickOf(row) === 'removed').length;
  if (removed > 0) parts.push(t('wiki.previewMapRemoved', { count: String(removed) }));
  const moved = rows.filter((row) => tickOf(row) === 'moved').length;
  if (moved > 0) parts.push(t('wiki.previewMapMoved', { count: String(moved) }));
  return parts.join(', ') || t('wiki.previewMapNone');
}

/** The decision of each stop in a preview: kept, dropped, or not yet decided (which an Apply keeps). */
export type WikiPlanStopDecision = 'kept' | 'dropped';

/** The ids an Apply leaves out (contract `chat.presses.apply`, dropped). */
export function wikiPlanDroppedIds(stops: readonly WikiPlanPreviewStop[], decisions: ReadonlyMap<number, WikiPlanStopDecision>): string[] {
  return stops.flatMap((stop, i) => (decisions.get(i) === 'dropped' ? stop.ids : []));
}

/** A document's row in the Documents block (board wiki-plan-change-diff 04 ④). */
export interface WikiPlanDirRow {
  /**
   * changed: a document the change changes, in its category; added: a new one; moved: one the change files under
   * another category, where it lands; ghost: where that one stood; shifted: one the change leaves as it was, whose
   * number moves because a document before it left its category; same: one it leaves alone, number and all (only the
   * directory tree lists these).
   */
  kind: 'changed' | 'added' | 'moved' | 'ghost' | 'shifted' | 'same';
  slug: string;
  /** Its number once the change is in; a ghost's, where it stood. */
  number: string;
  /** Its number in the version the card was drafted on, when that differs; null for a new one. */
  was: string | null;
  title: string;
  /** The title it had, when the change renames it. */
  titleBefore: string | null;
  /** What happens to it, tersely: "2 → 3.5 · ~1 changed", "renamed", "new · 6 sections · after 3.4 多端同步", "from 4.2 · Runner", "→ 3.6", "was 4.3". */
  note: string;
  /** The preview's stops that change it: what its progress counts and Drop document drops. Empty for ghosts and shifted rows. */
  stops: number[];
}

export interface WikiPlanDirGroup {
  key: string;
  title: string;
  /** A category the change opens. */
  opens: boolean;
  /** Its rows; a run of two or more shifted documents after the first folds into one line. */
  rows: Array<{ row: WikiPlanDirRow } | { fold: WikiPlanDirRow[] }>;
}

type DirDoc = { slug: string; category: string; title: string };

/** Each document's number in a plan: its category's place, then its place among that category's documents ("3.1"). */
function numbersOf(categories: ReadonlyArray<{ key: string }>, docs: readonly DirDoc[]): Map<string, string> {
  const counted = new Map<string, number>();
  const out = new Map<string, string>();
  for (const doc of docs) {
    const n = (counted.get(doc.category) ?? 0) + 1;
    counted.set(doc.category, n);
    const at = categories.findIndex((one) => one.key === doc.category);
    out.set(doc.slug, `${at < 0 ? categories.length + 1 : at + 1}.${n}`);
  }
  return out;
}

/** The plan's documents before a change and after it, placed as the press places them, with their numbers. */
function placedBy(base: Pick<WikiPlanVersion, 'categories' | 'docs'>, draft: NonNullable<WikiChatPlanChangeView['draft']>) {
  const categories = [...base.categories, ...draft.categories];
  const before: DirDoc[] = base.docs.map((doc) => ({ slug: doc.slug, category: doc.category, title: doc.title }));
  const after: DirDoc[] = [...before];
  for (const next of draft.docs) {
    const one = { slug: next.slug, category: next.category, title: next.title };
    const at = after.findIndex((doc) => doc.slug === next.slug);
    if (at >= 0 && after[at]!.category === next.category) after[at] = one;
    else {
      if (at >= 0) after.splice(at, 1);
      const last = after.map((doc) => doc.category).lastIndexOf(next.category);
      after.splice(last < 0 ? after.length : last + 1, 0, one);
    }
  }
  return { categories, before, after, was: numbersOf(base.categories, before), now: numbersOf(categories, after) };
}

/** Rows in the order of their numbers; a ghost sits where it stood, just before the document now at its number. */
function byPlace(a: WikiPlanDirRow, b: WikiPlanDirRow): number {
  const placeOf = (row: WikiPlanDirRow) => {
    const [c, n] = row.number.split('.').map(Number);
    return c! * 10000 + n! * 10 + (row.kind === 'ghost' ? 0 : 1);
  };
  return placeOf(a) - placeOf(b);
}

/**
 * What a plan card's change does to the plan's table of contents (board wiki-plan-change-diff 04 ④): only the categories
 * it touches, each with the documents it changes, adds or files there, where a moved one stood, and the documents whose
 * numbers shift behind it. Documents are placed as the press places them (`applyChange` in the apiserver's
 * wiki-plan.ts): in place while they keep their category, else after the last of their category. `dropped` holds the
 * preview's dropped stops: a move dropped is said so ("1 move dropped").
 */
export function wikiPlanDirectory(
  base: Pick<WikiPlanVersion, 'categories' | 'docs'>,
  change: WikiChatPlanChangeView,
  preview: WikiPlanPreview,
  dropped: ReadonlySet<number> = new Set(),
  t: WikiT = activeT(),
  lang: UiLanguage = activeLang(),
): WikiPlanDirGroup[] {
  const draft = change.draft;
  if (!draft) return [];
  const { categories, before, after, was, now } = placedBy(base, draft);
  const changed = new Set(draft.docs.map((doc) => doc.slug));
  const titleOf = (key: string) => categories.find((one) => one.key === key)?.title ?? key;

  const stopsOf = (slug: string): number[] => {
    const doc = preview.docs.find((one) => one.slug === slug);
    if (!doc) return [];
    const stops = new Set<number>();
    if (doc.fieldsStop !== null) stops.add(doc.fieldsStop);
    for (const row of doc.rows) if (row.stop !== null) stops.add(row.stop);
    return [...stops].sort((a, b) => a - b);
  };

  const noteOf = (slug: string, kind: WikiPlanDirRow['kind']): string => {
    const doc = preview.docs.find((one) => one.slug === slug)!;
    const view = change.docs.find((one) => one.slug === slug)!;
    const parts: string[] = [];
    if (kind === 'added') {
      parts.push(
        t('wiki.previewDirNew'),
        t('wiki.sectionCount', { count: doc.sectionsAfter, formatted: formatUiNumber(doc.sectionsAfter, lang) }),
      );
      const at = after.findIndex((one) => one.slug === slug);
      const left = after[at - 1];
      if (left && left.category === after[at]!.category) parts.push(t('wiki.previewDirAfter', { number: now.get(left.slug)!, title: left.title }));
      return parts.join(' · ');
    }
    if (kind === 'moved') parts.push(t('wiki.previewDirFrom', { was: was.get(slug)!, category: titleOf(before.find((one) => one.slug === slug)!.category) }));
    // Its sections moving out, by where they go; a dropped move is said so, not counted.
    const out = new Map<string, number>();
    let droppedMoves = 0;
    for (const row of doc.rows) {
      if (!row.movedTo) continue;
      if (row.stop !== null && dropped.has(row.stop)) droppedMoves += 1;
      else out.set(row.movedTo.split(' §')[0]!, (out.get(row.movedTo.split(' §')[0]!) ?? 0) + 1);
    }
    for (const [to, n] of out) parts.push(`${n} → ${to}`);
    const own = (kindOf: WikiPlanPreviewRowKind) => doc.rows.filter((row) => row.kind === kindOf && !row.movedFrom && !row.movedTo).length;
    if (own('added') > 0) parts.push(`+${own('added')}`);
    if (own('removed') > 0) parts.push(`−${own('removed')}`);
    if (own('changed') > 0) parts.push(t('wiki.previewDirChanged', { count: String(own('changed')) }));
    const into = doc.rows.filter((row) => row.movedFrom).length;
    if (into > 0) parts.push(t('wiki.previewDirMovedIn', { count: String(into) }));
    if (droppedMoves > 0) parts.push(t('wiki.previewDirMoveDropped', { count: droppedMoves }));
    if (view.fields.includes('title')) parts.push(t('wiki.previewDirRenamed'));
    const others = view.fields.filter((field) => field !== 'title' && field !== 'category');
    if (others.length > 0) parts.push(others.map((field) => (field in WIKI_CHAT_COPY.planFields ? wikiChatPlanFieldText(field, t) : field)).join(' · '));
    return parts.join(' · ');
  };

  const groups = new Map<string, WikiPlanDirRow[]>();
  const push = (category: string, row: WikiPlanDirRow) => groups.set(category, [...(groups.get(category) ?? []), row]);
  // Where moved documents stood, by category, in the old order, and each category's documents after them, shifted.
  for (const doc of before) {
    const next = after.find((one) => one.slug === doc.slug)!;
    if (next.category !== doc.category) {
      push(doc.category, { kind: 'ghost', slug: doc.slug, number: was.get(doc.slug)!, was: null, title: doc.title, titleBefore: null, note: `→ ${now.get(doc.slug)}`, stops: [] });
    }
  }
  for (const doc of after) {
    const old = before.find((one) => one.slug === doc.slug) ?? null;
    if (!changed.has(doc.slug)) {
      if (old && was.get(doc.slug) !== now.get(doc.slug)) {
        push(doc.category, { kind: 'shifted', slug: doc.slug, number: now.get(doc.slug)!, was: was.get(doc.slug)!, title: doc.title, titleBefore: null, note: t('wiki.previewDirWas', { was: was.get(doc.slug)! }), stops: [] });
      }
      continue;
    }
    const kind: WikiPlanDirRow['kind'] = !old ? 'added' : old.category !== doc.category ? 'moved' : 'changed';
    push(doc.category, {
      kind,
      slug: doc.slug,
      number: now.get(doc.slug)!,
      was: old && was.get(doc.slug) !== now.get(doc.slug) ? was.get(doc.slug)! : null,
      title: doc.title,
      titleBefore: old && old.title !== doc.title ? old.title : null,
      note: noteOf(doc.slug, kind),
      stops: stopsOf(doc.slug),
    });
  }
  return categories
    .filter((category) => groups.has(category.key))
    .map((category) => {
      const rows = groups.get(category.key)!.sort(byPlace);
      const out: WikiPlanDirGroup['rows'] = [];
      for (let i = 0; i < rows.length; ) {
        // Shifted documents: the first stays a row, two or more after it fold.
        if (rows[i]!.kind === 'shifted') {
          let j = i;
          while (j + 1 < rows.length && rows[j + 1]!.kind === 'shifted') j += 1;
          out.push({ row: rows[i]! });
          if (j - i >= 2) out.push({ fold: rows.slice(i + 1, j + 1) });
          else for (const row of rows.slice(i + 1, j + 1)) out.push({ row });
          i = j + 1;
          continue;
        }
        out.push({ row: rows[i]! });
        i += 1;
      }
      return { key: category.key, title: category.title, opens: draft.categories.some((one) => one.key === category.key), rows: out };
    });
}

/** A fold of shifted documents: "4.3–4.5 · 3 move up one, were 4.4–4.6". */
export function wikiPlanDirFoldLine(rows: readonly WikiPlanDirRow[], t: WikiT = activeT()): string {
  const first = rows[0]!;
  const last = rows[rows.length - 1]!;
  const by = Number(first.was!.split('.')[1]) - Number(first.number.split('.')[1]);
  const how = by === 1
    ? t('wiki.previewDirMoveUpOne')
    : by === -1
      ? t('wiki.previewDirMoveDownOne')
      : by > 0
        ? t('wiki.previewDirMoveUp', { count: String(by) })
        : t('wiki.previewDirMoveDown', { count: String(-by) });
  return t('wiki.previewDirFold', {
    first: first.number,
    last: last.number,
    count: String(rows.length),
    how,
    wasFirst: first.was!,
    wasLast: last.was!,
  });
}

/**
 * The wiki's directory column while a preview is open (board wiki-plan-change-diff 04 ⑤): every category of the plan as
 * the change leaves it, the Documents block's rows among the documents it leaves alone. Beside a change one neighbour
 * stays on each side; the rest of a run folds, as does a category the change does not touch.
 */
export function wikiPlanTree(
  base: Pick<WikiPlanVersion, 'categories' | 'docs'>,
  change: WikiChatPlanChangeView,
  directory: readonly WikiPlanDirGroup[],
): WikiPlanDirGroup[] {
  if (!change.draft) return [];
  const { categories, after, now } = placedBy(base, change.draft);
  const calm = (row: WikiPlanDirRow | undefined) => row === undefined || row.kind === 'same' || row.kind === 'shifted';
  return categories.flatMap((category) => {
    const group = directory.find((one) => one.key === category.key);
    const touched = (group?.rows ?? []).flatMap((one) => ('row' in one ? [one.row] : one.fold));
    const listed = new Set(touched.filter((row) => row.kind !== 'ghost').map((row) => row.slug));
    const same = after
      .filter((doc) => doc.category === category.key && !listed.has(doc.slug))
      .map((doc): WikiPlanDirRow => ({ kind: 'same', slug: doc.slug, number: now.get(doc.slug)!, was: null, title: doc.title, titleBefore: null, note: '', stops: [] }));
    const rows = [...touched, ...same].sort(byPlace);
    if (rows.length === 0) return [];
    const out: WikiPlanDirGroup['rows'] = [];
    let run: WikiPlanDirRow[] = [];
    const flush = () => {
      if (run.length > 1) out.push({ fold: run });
      else for (const row of run) out.push({ row });
      run = [];
    };
    rows.forEach((row, i) => {
      if (calm(row) && calm(rows[i - 1]) && calm(rows[i + 1])) run.push(row);
      else {
        flush();
        out.push({ row });
      }
    });
    flush();
    return [{ key: category.key, title: category.title || category.key, opens: group?.opens ?? false, rows: out }];
  });
}

/** A fold of the directory column: "1.1–1.3 · 3 unchanged", "4.3–4.5 · 3 unchanged, were 4.4–4.6". */
export function wikiPlanTreeFoldLine(rows: readonly WikiPlanDirRow[], t: WikiT = activeT()): string {
  const first = rows[0]!;
  const last = rows[rows.length - 1]!;
  return first.was
    ? t('wiki.previewTreeFoldWere', {
        first: first.number,
        last: last.number,
        count: String(rows.length),
        wasFirst: first.was,
        wasLast: last.was!,
      })
    : t('wiki.previewTreeFold', {
        first: first.number,
        last: last.number,
        count: String(rows.length),
      });
}
