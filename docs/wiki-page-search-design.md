# Wiki page search

Status: steps 1 to 3 (web and server) built; step 4 (iOS, macOS, Android) is not. Read against the code at `d443fc5bd8`. Reviewed by Claude Fable 5.2 on 2026-12-23 (approve with
changes); its required changes are in this version. Mockup: `docs/mocks/wiki-page-search`.

## 1. What is wrong today

1. **No search inside a wiki on a desktop.** The November column redesign (board `docs/mocks/wiki-rail-name`) left the search
   box out of the column because ⌘K searched the wiki from any page. Since `fc9ab58b78` (2026-12-14) ⌘K lists sessions only.
   The page's own search line is `display: none` beside the column (`src/web/src/index.css`, `.wk-page--railed > .wk-search`);
   it shows only when a docked chat folds the column away.
2. **Documents cannot be found.** `GET /wiki/search` (`wiki-retrieval.ts`) searches entries only. Documents
   (`WikiDoc` > `WikiDocSection` > `WikiDocSentence`) are searched only by a wiki chat's `wiki_read` (`wiki-chat-read.ts`, `searchBody`).
3. **Web ignores the current wiki.** `wikiSearchQuery` sends no `space`, and a row does not name its wiki. iOS, macOS and
   Android send the current space.
4. **A failed search reads as no results** on web, iOS, macOS and Android.

## 2. Design

### Where search lives
- Desktop: a "Search the wiki" box in the directory column, fixed under the wiki's name; the directory scrolls beneath it.
  When a docked chat folds the column away, today's search line shows instead. The two never show together.
- Web on a phone: the wiki home keeps its box. Reading pages, Activity and Review, which have none, get a search icon in their
  top row.
- iPhone, iPad and Android: the search line their wiki home has. Results replace the home's cards beneath it.
- Mac: its home has no search line and its ⌘K lists sessions only, so its directory column gets the web's box, which opens a
  search panel over the wiki on screen.
- All-wikis page: keeps "Search all wikis".
- ⌘K stays sessions-only (owner's decision).

### Scope
- Opened inside a wiki, the palette searches that wiki, shown as a removable chip with the wiki's icon. The chip's x, or
  Backspace in an empty field, widens to all wikis. The all-wikis page opens it unscoped.
- Searching all wikis, each result names its wiki, from the spaces list the page already holds.

### Results, in the existing palette (`SessionSearch.tsx`, wiki mode)
- Two groups: Documents, then Entries. A group with nothing in it has no heading.
- A document result is a written section of a document in the confirmed plan: "Document › Section" and one sentence with the
  matches highlighted, clipped around the match. It opens `/wiki/<space>/d/<doc>#sec-<key>`.
- 5 sections show at first. "Show all N" opens the rest in place, up to the server's 20; past that the foot says "Top 20 of N".
- No confirmed plan, or no written section: entries only.

### Matching documents
- A section matches when its document title, section title and sentences together hold every word, case-insensitively, as
  substrings. A typo can therefore still find an entry but not a document.
- Order: words in the document title, then in the section title, then the query as typed in one sentence, then every word in one
  sentence, then spread over sentences; ties keep the plan's order. The sentence shown is the one holding the most words.
- A document whose title holds every word puts only its best section first. Its others rank by what they say themselves, and are
  left out when they hold none of the words, so one title does not fill the list.
- Withdrawn sentences are never matched or shown. Tainted, unsourced and unverified ones are, because the owner reads them on
  the page. The withholding in `wiki-chat-read.ts` is a rule for the chat agent and is not copied here.
- Documents are searched from 3 characters, or one two-character Chinese, Japanese or Korean word. Below that, and for a file
  path, only entries answer, and the palette's foot says so.

### Other states
- Nothing typed: the foot's hint, as today.
- No results: "No matches in <wiki>", with "Search all wikis" when scoped.
- Error: "Search failed", with "Retry". Never shown as no results.

### Keyboard and screen readers
"Show all", "Search all wikis" and "Retry" are rows the arrows reach and Enter runs; group headings are not. The list has
listbox and option roles, and the result count, the empty state and the error are announced.

## 3. API
- `GET /wiki/search` gains `docs: { searched, total, words, hits }` beside `hits`, only when asked for with `include=docs`. `limit` stays the
  entries' own. An answer without `include=docs` is unchanged, so older apps keep working.
- Matching runs in SQL (section to document to space), not by loading a space's sentences into memory. There is no trigram index:
  the review asked for one, but the words may be split between titles and sentences, so every section has to be looked at, and
  its sentences are already reached by their (section_id, position) key. Measured on 2026-12-23 on a busy development machine
  (PostgreSQL 16, generated sentences of 159 characters, five queries of 15 runs each, median): 12 to 18 ms for 4,200 sentences,
  45 to 74 ms for 20,000, 155 to 229 ms for 80,000. No production wiki was measured.
- The runner door and the agents' `wiki_search` stay entries-only. `docs/wiki-contract.md` says both doors give the same shape,
  so that sentence is changed with it.

## 4. Steps
1. Web: the desktop box, the phone icon, current-wiki scope, wiki names, the error state. Correct the help article in English and
   Chinese (`docs/help/wiki/what-the-wiki-is.md` and its zh-Hans copy), which say ⌘K searches the wiki, and the same stale
   comment in `WikiPage.tsx`. `SessionSearch.wiki.test.tsx` pins the unscoped opening and changes.
2. Server: document results, the contract and `wiki-search.pg.spec.ts`.
3. Web: the Documents group.
4. iOS, Android: document rows and the error state in the search their wiki home already has. macOS: the column's box and the
   panel. (This step first said the Mac's home had a search; its desktop layout does not.)

## 5. Not in this version
Semantic search, filters, a full results page, recently opened documents, a link to the wiki chat from no results, search from a
reading page in the native apps, highlighting the matched sentence after opening it, and the older topic articles.

## 6. Decided by the owner (2026-12-23)
1. Default scope: the current wiki.
2. Order: documents first, then entries.
