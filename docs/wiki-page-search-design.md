# Wiki page search

Status: draft, not built. Read against the code at `d443fc5bd8`.

## 1. What is wrong today

1. **No search inside a wiki on a desktop.** The November column redesign (board `docs/mocks/wiki-rail-name`) left the search
   box out of the column because ⌘K searched the wiki from any page. Since `fc9ab58b78` (2026-12-14) ⌘K lists sessions only.
   The page's own search line is `display: none` beside the column (`src/web/src/index.css`, `.wk-page--railed > .wk-search`).
2. **Documents cannot be found.** `GET /wiki/search` (`wiki-retrieval.ts`) searches entries only. Documents
   (`WikiDoc` > `WikiDocSection` > `WikiDocSentence`) are searched only by a wiki chat's `wiki_read` (`wiki-chat-read.ts`, `searchBody`).
3. **Web ignores the current wiki.** `wikiSearchQuery` sends no `space`, and a row does not name its wiki. iOS, macOS and
   Android send the current space.
4. **A failed search reads as no results** on web, iOS, macOS and Android.

## 2. Design

### Where search lives
- Desktop: a "Search the wiki" box in the directory column, fixed under the wiki's name; the directory scrolls beneath it.
- Phone: the wiki home keeps its box; reading pages, which have none, get a search icon in the crumb row.
- All-wikis page: keeps "Search all wikis".
- ⌘K stays sessions-only (owner's decision).

### Scope
- Opened inside a wiki, the palette searches that wiki, shown as a removable chip. Removing it searches all wikis.
- Searching all wikis, each result names its wiki.

### Results, in the existing palette (`SessionSearch.tsx`, wiki mode)
- Two groups: Documents, then Entries.
- A document result is a section: "Document › Section" and the matching sentence, highlighted. At most 5, then "Show all".
  It opens `/wiki/<space>/d/<doc>#sec-<key>`.
- Title matches rank above body matches. Withdrawn sentences are never matched or shown.
- A file path matches entries only, as today.

### Other states
- Nothing typed: recently opened documents.
- No results: "No matches in <wiki>", with "Search all wikis" and "Ask the wiki chat".
- Error: "Search failed", with "Retry".

## 3. API
`GET /wiki/search` gains a separate additive `docs` array beside `hits`, returned only when asked for with `include=docs`.
The runner door and the agents' `wiki_search` stay entries-only, as the contract requires.

## 4. Steps
1. Web: the desktop box, current-wiki scope, wiki names, the error state; correct `docs/help/wiki/what-the-wiki-is.md`, which says ⌘K searches the wiki.
2. Server and web: document results.
3. iOS, macOS, Android: document results, the error state, the phone search icon.

## 5. Not in this version
Semantic search, filters, a full results page, and the older topic articles.

## 6. Open decisions for the owner
1. Default scope: the current wiki (proposed) or all wikis.
2. Order: documents first (proposed) or entries first.
