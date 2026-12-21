import {
  WIKI_CHAT_COPY,
  wikiDocSentenceDiff,
  wikiPlanFieldsId,
  wikiPlanMoveId,
  wikiPlanSectionId,
  type WikiChatPlanChangeView,
  type WikiChatPlanField,
  type WikiDocSentenceRow,
  type WikiPlanDocInput,
  type WikiPlanSectionKind,
  type WikiPlanVersion,
} from '@orbit/shared';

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
  counts: { added: number; removed: number; changed: number; renumbered: number; fields: number };
}

type BaseDoc = WikiPlanVersion['docs'][number];
type DraftDoc = WikiPlanDocInput;

export const wikiPlanPreviewAnchor = (slug: string, what: string): string => `wk-pv-${slug}-${what}`;

const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

function fieldValue(doc: BaseDoc | DraftDoc, field: WikiChatPlanField, categories: ReadonlyArray<{ key: string; title: string }>): string | string[] {
  switch (field) {
    case 'audience':
      return doc.audience;
    case 'scopeIn':
      return doc.scopeIn;
    case 'scopeOut':
      return doc.scopeOut.map((one) => one.text);
    case 'length':
      return `${doc.length.min.toLocaleString('en-US')}–${doc.length.max.toLocaleString('en-US')} characters`;
    case 'category':
      return categories.find((one) => one.key === doc.category)?.title ?? doc.category;
    default: {
      const value = (doc as unknown as Record<string, unknown>)[field];
      return typeof value === 'string' ? value : JSON.stringify(value ?? '');
    }
  }
}

/** What the plan fields are called on the page (contract `chat.copy.planFields`, capitalised). */
export function wikiPlanFieldLabel(field: WikiChatPlanField): string {
  const words = (WIKI_CHAT_COPY.planFields as Record<string, string>)[field] ?? field;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function wikiPlanPreview(base: WikiPlanVersion, change: WikiChatPlanChangeView): WikiPlanPreview | null {
  const draft = change.draft;
  if (!draft) return null;
  const categories = [...base.categories, ...draft.categories];
  const stops: WikiPlanPreviewStop[] = [];
  const counts = { added: 0, removed: 0, changed: 0, renumbered: 0, fields: 0 };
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
      ? view.fields.map((field) => ({ field, label: wikiPlanFieldLabel(field), before: fieldValue(before, field, categories), after: fieldValue(next, field, categories) }))
      : [];
    let fieldsStop: number | null = null;
    if (fields.length > 0) {
      fieldsStop = stops.length;
      counts.fields += fields.length;
      stops.push({ ids: [wikiPlanFieldsId(view.slug)], doc: view.slug, anchor: wikiPlanPreviewAnchor(view.slug, 'fields'), label: `${view.number} document fields` });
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
        stop.label = `${view.number} §${stop.label.split('§')[1]!.split(/[–\s]/u)[0]}–${row.number} added`;
        return;
      }
      row.stop = stops.length;
      const what = row.kind === 'removed' ? `§${row.was} removed` : row.kind === 'added' ? `§${row.number} added` : `§${row.number} changed`;
      stops.push({ ids: [row.id!], doc: view.slug, anchor: wikiPlanPreviewAnchor(view.slug, row.key + (row.kind === 'removed' ? '-was' : '')), label: `${view.number} ${what}` });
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
  return { docs, stops, counts };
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
export function wikiPlanFoldLine(rows: readonly WikiPlanPreviewRow[]): string {
  const moved = rows.some((row) => row.was !== row.number);
  const first = rows[0]!;
  const last = rows[rows.length - 1]!;
  const n = rows.length;
  if (!moved) return `${n} unchanged`;
  return n === 1 ? `1 unchanged, was §${first.was}` : `${n} unchanged, were §${first.was}–§${last.was}`;
}

/** The fold's place: "§10–12". */
export function wikiPlanFoldPlace(rows: readonly WikiPlanPreviewRow[]): string {
  const first = rows[0]!;
  const last = rows[rows.length - 1]!;
  return rows.length === 1 ? `§${first.number}` : `§${first.number}–${last.number}`;
}

/** A covers or question rewritten, sentence by sentence (the comparison See changes draws), kept sentences included. */
export function wikiPlanTextDiff(before: string, after: string): WikiDocSentenceRow[] {
  const split = (text: string) => text.split(/(?<=[。！？.!?;；])\s*/u).filter((one) => one.trim().length > 0);
  return wikiDocSentenceDiff(split(before), split(after)).rows;
}

/** A list field's items: each kept, removed or added, in the new order with the removed ones where they stood. */
export function wikiPlanListDiff(before: readonly string[], after: readonly string[]): WikiDocSentenceRow[] {
  return wikiDocSentenceDiff(before, after).rows;
}

/**
 * The counts the card wears (board wiki-plan-change-diff 02 ②): "+1 document", "+8 sections", "−1 section", "~3 changed",
 * "5 fields". Renumbering is left off: it follows from the others, and the preview says each section's "was §N".
 */
export function wikiPlanPreviewChips(preview: Pick<WikiPlanPreview, 'docs' | 'counts'>): Array<{ tone: 'add' | 'rem' | 'chg'; text: string }> {
  const { counts } = preview;
  const chips: Array<{ tone: 'add' | 'rem' | 'chg'; text: string }> = [];
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const docs = preview.docs.filter((doc) => doc.added).length;
  if (docs > 0) chips.push({ tone: 'add', text: `+${plural(docs, 'document')}` });
  if (counts.added > 0) chips.push({ tone: 'add', text: `+${plural(counts.added, 'section')}` });
  if (counts.removed > 0) chips.push({ tone: 'rem', text: `−${plural(counts.removed, 'section')}` });
  if (counts.changed > 0) chips.push({ tone: 'chg', text: `~${counts.changed} changed` });
  if (counts.fields > 0) chips.push({ tone: 'chg', text: plural(counts.fields, 'field') });
  return chips;
}

/** The most ticks a document's change map draws; a longer document's sections share ticks. */
export const WIKI_PLAN_MAP_TICKS = 40;

/**
 * A document's change map on the card (board wiki-plan-change-diff 02 ② c): a tick per section in the change's order,
 * removed ones where they stood. Past `max` sections, runs of them share a tick, which wears the most telling kind of
 * its sections: added, then changed, then removed.
 */
export function wikiPlanMapTicks(rows: readonly WikiPlanPreviewRow[], max = WIKI_PLAN_MAP_TICKS): WikiPlanPreviewRowKind[] {
  if (rows.length <= max) return rows.map((row) => row.kind);
  const rank: WikiPlanPreviewRowKind[] = ['added', 'changed', 'removed', 'same'];
  return Array.from({ length: max }, (_, i) => {
    const run = rows.slice(Math.floor((i * rows.length) / max), Math.floor(((i + 1) * rows.length) / max));
    return rank.find((kind) => run.some((row) => row.kind === kind)) ?? 'same';
  });
}

/** The decision of each stop in a preview: kept, dropped, or not yet decided (which an Apply keeps). */
export type WikiPlanStopDecision = 'kept' | 'dropped';

/** The ids an Apply leaves out (contract `chat.presses.apply`, dropped). */
export function wikiPlanDroppedIds(stops: readonly WikiPlanPreviewStop[], decisions: ReadonlyMap<number, WikiPlanStopDecision>): string[] {
  return stops.flatMap((stop, i) => (decisions.get(i) === 'dropped' ? stop.ids : []));
}

/** The banner's tally: "2 kept · 1 dropped · 3 left". */
export function wikiPlanTally(total: number, decisions: ReadonlyMap<number, WikiPlanStopDecision>): string {
  const kept = [...decisions.values()].filter((one) => one === 'kept').length;
  const dropped = [...decisions.values()].filter((one) => one === 'dropped').length;
  return `${kept} kept · ${dropped} dropped · ${total - kept - dropped} left`;
}
