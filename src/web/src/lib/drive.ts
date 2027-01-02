import { useEffect, useState } from 'react';
import { queryOptions } from '@tanstack/react-query';
import { formatUiDate, formatUiNumber, type UiLanguage } from '@orbit/shared';
import { api, ApiError, authedFetch, type ShareLink } from '../api';
import { extension, isMarkdown } from './fileExtension';
import { englishTranslator, type Translator } from './locale';

/**
 * Drive: the account's drive as the owner's routes answer it (docs/drive-technical-design.md §4.1,
 * apiserver drive/drive.controller.ts). Every read here declares `meta.entities: ['drive']`, so the control plane's
 * `drive.changed` (one write committed) re-reads what the page shows.
 */

/** Who last wrote an entry or a version (§3.6). An agent's session is kept only where the door could check it. */
export interface DriveWriter {
  kind: 'OWNER' | 'AGENT' | string;
  sessionId: string | null;
  runnerId: string | null;
}

export interface DriveEntry {
  id: string;
  parentId: string | null;
  kind: 'FILE' | 'FOLDER' | string;
  name: string;
  sizeBytes: number;
  mtime: string;
  currentVersionId: string | null;
  seq: number;
  createdAt: string;
  updatedAt: string;
  lastWriter: DriveWriter & { at: string };
  trashedAt: string | null;
  trashGroupId: string | null;
  /** On a read of one entry: `/a/b/name` under the drive's root. */
  path?: string;
  /** On a search result: the folder it sits in, `/a/b` (`/` for the top level). */
  folderPath?: string;
}

export interface DriveListing {
  folder: DriveEntry;
  entries: DriveEntry[];
  nextCursor: string | null;
}

export interface DriveVersion {
  id: string;
  entryId: string;
  sizeBytes: number;
  chunkCount: number;
  createdAt: string;
  current: boolean;
  writer: DriveWriter;
  replacedAt: string | null;
  trashGroupId: string | null;
}

export interface DriveTrashGroup {
  id: string;
  kind: 'DELETE' | 'VERSION' | string;
  folderId: string | null;
  folderPath: string;
  createdAt: string;
  itemCount: number;
  sizeBytes: number;
  actor: DriveWriter;
  items: DriveEntry[];
  version: (DriveVersion & { entry: DriveEntry }) | null;
}

/** What the share check found (§9): the shape and line of a credential, never the credential itself. */
export interface DriveShareWarning {
  kind: string;
  line: number;
}

export interface DriveShareCheck {
  versionId: string;
  warnings: DriveShareWarning[];
  checkedBytes: number;
  /** Only the start of the file was read: the scan stops at 25 MiB or 20 s. */
  partial: boolean;
}

/** A drive file's link as `GET /share-links?kind=DRIVE_FILE` lists it; `root.pinnedIsCurrent` is false once the file moved on. */
export type DriveShareLink = Omit<ShareLink, 'kind' | 'root'> & {
  kind: 'DRIVE_FILE';
  root: { id: string; title: string; pinnedIsCurrent: boolean };
};

export interface DriveShareAnswer extends Omit<DriveShareCheck, 'versionId'> {
  link: DriveShareLink;
}

const enc = encodeURIComponent;

// ── reads ──────────────────────────────────────────────────────────────────────────────────────

/** Every page of a folder (the root when `parentId` is null): a folder is read whole, a thousand names a page. */
export async function listFolder(parentId: string | null): Promise<DriveListing> {
  let cursor: string | null = null;
  let listing: DriveListing | null = null;
  do {
    const params = new URLSearchParams({ limit: '1000' });
    if (parentId) params.set('parentId', parentId);
    if (cursor) params.set('cursor', cursor);
    const page: DriveListing = await api<DriveListing>(`/drive/entries?${params}`);
    listing = listing ? { ...page, entries: [...listing.entries, ...page.entries] } : page;
    cursor = page.nextCursor;
  } while (cursor);
  return { ...listing, entries: sortDriveEntries(listing.entries) };
}

const nameOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Folders first, then files, each by name as Finder and the Mac app order them: case aside, "file2" before "file10". */
export function sortDriveEntries(entries: readonly DriveEntry[]): DriveEntry[] {
  return [...entries].sort((a, b) => {
    if ((a.kind === 'FOLDER') !== (b.kind === 'FOLDER')) return a.kind === 'FOLDER' ? -1 : 1;
    return nameOrder.compare(a.name, b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  });
}

/** A folder's Size column once its listing is read, as the Mac app says it: "1 item", "18 items". */
export function driveItemCount(n: number, t: Translator['t'] = englishTranslator.t, locale: UiLanguage = 'en'): string {
  return t('drive.itemCount', { count: n, formatted: formatUiNumber(n, locale) });
}

export const driveFolderQuery = (parentId: string | null) =>
  queryOptions({
    queryKey: ['drive', 'folder', parentId] as const,
    meta: { entities: ['drive'] },
    queryFn: () => listFolder(parentId),
  });

export interface DriveSearchResult {
  entries: DriveEntry[];
  nextCursor: string | null;
}

/** Live entries anywhere in the drive whose name contains `q`, each with its path and folder (the first page, by name). */
export const driveSearchQuery = (q: string) =>
  queryOptions({
    queryKey: ['drive', 'search', q] as const,
    meta: { entities: ['drive'] },
    queryFn: () => api<DriveSearchResult>(`/drive/search?${new URLSearchParams({ q, limit: '100' })}`),
  });

/** `value` once it has stood still for `ms`: what a search box asks the server with. */
export function useSettled(value: string, ms = 250): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

export const driveEntryQuery = (id: string | null) =>
  queryOptions({
    queryKey: ['drive', 'entry', id] as const,
    meta: { entities: ['drive'] },
    queryFn: () => api<DriveEntry>(`/drive/entries/${enc(id!)}`),
    enabled: id != null,
  });

export async function listTrash(): Promise<DriveTrashGroup[]> {
  let cursor: string | null = null;
  const groups: DriveTrashGroup[] = [];
  do {
    const params = new URLSearchParams({ limit: '200' });
    if (cursor) params.set('cursor', cursor);
    const page: { groups: DriveTrashGroup[]; nextCursor: string | null } = await api(`/drive/trash?${params}`);
    groups.push(...page.groups);
    cursor = page.nextCursor;
  } while (cursor);
  return groups;
}

export const driveTrashQuery = () =>
  queryOptions({ queryKey: ['drive', 'trash'] as const, meta: { entities: ['drive'] }, queryFn: listTrash });

/** The drive files' links, asked for by name: Settings → Shared links does not ask for this kind. */
export const driveShareLinksQuery = () =>
  queryOptions({
    queryKey: ['drive', 'share-links'] as const,
    meta: { entities: ['drive'] },
    queryFn: async () =>
      (await api<{ links: DriveShareLink[] }>('/share-links?kind=DRIVE_FILE')).links.filter(
        (link) => link.kind === 'DRIVE_FILE' && link.state !== 'ENDED',
      ),
  });

// ── writes ─────────────────────────────────────────────────────────────────────────────────────

export const createDriveFolder = (parentId: string | null, name: string) =>
  api<DriveEntry>('/drive/folders', { method: 'POST', body: { ...(parentId ? { parentId } : {}), name } });

export const renameDriveEntry = (id: string, name: string) =>
  api<DriveEntry>(`/drive/entries/${enc(id)}`, { method: 'PATCH', body: { name } });

export const moveDriveEntry = (id: string, parentId: string) =>
  api<DriveEntry>(`/drive/entries/${enc(id)}`, { method: 'PATCH', body: { parentId } });

/** Move to Trash; the group it answers is what Undo restores. */
export const trashDriveEntry = (id: string) =>
  api<{ trashGroupId: string }>(`/drive/entries/${enc(id)}`, { method: 'DELETE' });

/** Restore one item of a group (and what hangs under it), leaving the rest in Trash (board frame 6, rule 3). */
export const restoreDriveItem = (groupId: string, entryId: string) =>
  api<{ entryIds: string[] }>(`/drive/trash/groups/${enc(groupId)}/items/${enc(entryId)}/restore`, { method: 'POST' });

export const restoreDriveGroup = (groupId: string) =>
  api<{ entryIds: string[] }>(`/drive/trash/groups/${enc(groupId)}/restore`, { method: 'POST' });

export const deleteDriveGroup = (groupId: string) =>
  api<{ deleted: true }>(`/drive/trash/groups/${enc(groupId)}`, { method: 'DELETE' });

export const emptyDriveTrash = () => api<{ deleted: true }>('/drive/trash', { method: 'DELETE' });

export const restoreDriveVersion = (versionId: string, as: 'CURRENT' | 'COPY') =>
  api<DriveEntry>(`/drive/versions/${enc(versionId)}/restore`, { method: 'POST', body: { as } });

export const checkDriveShare = (fileId: string) =>
  api<DriveShareCheck>(`/drive/entries/${enc(fileId)}/share-check`, { method: 'POST' });

/** Share the file's current version, or move its link there ("Share this version"). Only the owner's login reaches it. */
export const shareDriveFile = (fileId: string) =>
  api<DriveShareAnswer>('/share-links', { method: 'POST', body: { kind: 'DRIVE_FILE', driveEntryId: fileId } });

export const stopSharing = (linkId: string) => api<void>(`/share-links/${enc(linkId)}`, { method: 'DELETE' });

/**
 * Download a file (its current version, or `versionId`) as the browser's own download: the server mints a short-lived URL
 * that needs no login header, and the page navigates to it, so the browser streams the bytes to disk with its download
 * manager however large the file is (D12). Nothing is read into the page.
 */
export async function downloadDriveFile(fileId: string, versionId?: string): Promise<void> {
  const { path } = await api<{ path: string; expiresAt: string }>(`/drive/entries/${enc(fileId)}/download-link`, {
    method: 'POST',
    body: versionId ? { versionId } : {},
  });
  const a = document.createElement('a');
  a.href = path;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/**
 * A URL a `<video>` streams a video from (apiserver drive-download-links.ts): it needs no login header, answers ranges
 * with the video's type, and lasts six hours, so an episode plays and seeks to its end.
 */
export async function drivePlayUrl(fileId: string): Promise<string> {
  const { path } = await api<{ path: string; expiresAt: string }>(`/drive/entries/${enc(fileId)}/download-link`, {
    method: 'POST',
    body: { play: true },
  });
  return path;
}

/** Resolve a live Drive path (such as `/6682.mov`) to its entry (§4.1). */
export function resolveDrivePath(path: string): Promise<DriveEntry> {
  return api<DriveEntry>(`/drive/resolve?${new URLSearchParams({ path })}`);
}

/** A file's bytes (or one version's) as a blob, for a preview: `maxBytes` reads only the start. Never a download. */
export async function driveBlob(path: 'entries' | 'versions', id: string, maxBytes?: number): Promise<Blob> {
  const res = await authedFetch(`/api/drive/${path}/${enc(id)}/content`, {
    headers: maxBytes ? { range: `bytes=0-${maxBytes - 1}` } : {},
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { message?: string; code?: string };
    throw new ApiError(body.message ?? res.statusText, res.status, body.code, body);
  }
  return res.blob();
}

// ── how a row reads ────────────────────────────────────────────────────────────────────────────

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];

/** "1.2 MB", "18 KB", "212 MB", "3 KB": one decimal under ten, none above. */
export function formatSize(bytes: number): string {
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < UNITS.length - 1) {
    value /= 1000;
    unit += 1;
  }
  if (unit === 0) return `${value} B`;
  return `${value < 10 ? value.toFixed(1).replace(/\.0$/, '') : Math.round(value)} ${UNITS[unit]}`;
}

const BINARY_UNITS = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];

/**
 * "52.1 GiB", "50 GiB", "1 TiB": binary units, one decimal under 100, none above — how a Drive quota reads wherever it is
 * shown or set, so that the 50 GiB an administrator set reads back as 50 GiB (formatSize would say 54 GB).
 */
export function formatBinarySize(bytes: number): string {
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < BINARY_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  if (unit === 0) return `${value} B`;
  return `${value < 100 ? Math.round(value * 10) / 10 : Math.round(value)} ${BINARY_UNITS[unit]}`;
}

/**
 * What is said beside the Drive's figure (docs/mocks/drive-usage-states): "Updating…" while it is `stale`, "as of 14:02"
 * (the reader's time, with the day when it is not today) once it is over 10 minutes old, or when reading it again failed
 * and it stays on screen; both on one line; null otherwise. OrbitKit and the Android core say the same.
 */
export function storageFreshness(
  usage: { asOf?: string; stale?: boolean },
  now = new Date(),
  refreshFailed = false,
  t: Translator['t'] = englishTranslator.t,
  locale: UiLanguage = 'en',
): string | null {
  const parts: string[] = [];
  const at = usage.asOf ? new Date(usage.asOf) : null;
  if (at && (refreshFailed || now.getTime() - at.getTime() > 10 * 60_000)) {
    const time = at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    const day = at.toDateString() === now.toDateString() ? '' : `${formatUiDate(at, locale, { month: 'short', day: 'numeric' })}, `;
    parts.push(t('settings.storageAsOf', { when: `${day}${time}` }));
  }
  if (usage.stale) parts.push(t('settings.storageUpdating'));
  return parts.length > 0 ? parts.join(' · ') : null;
}

/** The code of a Drive write refused because the account's Drive is at its quota (507). */
export const DRIVE_STORAGE_FULL = 'DRIVE_STORAGE_FULL';

/** What an upload refused for a full Drive says, from the refusal's used and quota bytes. */
export function driveFullMessage(
  refusal: { usedBytes?: number; quotaBytes?: number },
  name: string,
  size: number,
  t: Translator['t'] = englishTranslator.t,
): string {
  if (refusal.usedBytes !== undefined && refusal.quotaBytes !== undefined) {
    return t('drive.fullUploadWithUsage', {
      used: formatBinarySize(refusal.usedBytes),
      quota: formatBinarySize(refusal.quotaBytes),
      name,
      size: formatBinarySize(size),
    });
  }
  return t('drive.fullUploadNoUsage', { name, size: formatBinarySize(size) });
}

/** "14:02" today, "Yesterday", "Nov 16" this year, "Nov 16, 2025" before. */
export function formatWhen(
  iso: string,
  now = new Date(),
  t: Translator['t'] = englishTranslator.t,
  locale: UiLanguage = 'en',
): string {
  const at = new Date(iso);
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(now) - day(at)) / 86_400_000);
  if (days === 0) return at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  if (days === 1) return t('drive.yesterday');
  return formatUiDate(at, locale, {
    month: 'short',
    day: 'numeric',
    ...(at.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
}

const PICTURES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
};

/** The picture type a name says, for the preview; the store answers every file as bytes. */
export const pictureType = (name: string): string | null => PICTURES[extension(name)] ?? null;

export { isMarkdown };

const TEXT = new Set(
  (
    'txt text log csv tsv json jsonl ndjson yaml yml toml ini cfg conf env properties xml sql sh bash zsh fish ps1 ' +
    'bat cmd py rb go mod sum rs ts tsx js jsx mjs cjs css scss less vue svelte swift kt kts java c h cc cpp hpp cs ' +
    'php lua r pl dart ex exs erl hs ml zig tf hcl nix gradle groovy cmake mk mdx plist xcconfig pbxproj podspec ' +
    'entitlements lock diff patch gitignore editorconfig npmrc dockerfile makefile graphql proto tex rst srt vtt'
  ).split(' '),
);

/** Plain text or code, shown as it is written. */
export const isText = (name: string): boolean => {
  const base = name.split(/[\\/]/).pop() ?? name;
  return TEXT.has(extension(base)) || TEXT.has(base.replace(/^\.+/, '').toLowerCase());
};

/**
 * The words a text preview shows: a whole JSON file laid out one value per line, indented two spaces, its keys in their
 * own order (a minified file is otherwise one line too wide to read); any other text, or JSON that doesn't parse (one
 * cut at the preview's limit), as it is written.
 */
export const previewText = (name: string, text: string): string => {
  if (extension(name) !== 'json') return text;
  try {
    JSON.parse(text);
  } catch {
    return text;
  }
  return indentedJson(text);
};

/** Re-lays valid JSON out; strings, numbers and key order stay exactly as written, and `{}` / `[]` stay empty. */
const indentedJson = (text: string): string => {
  const out: string[] = [];
  let depth = 0;
  let inString = false;
  let escaped = false;
  const newline = () => out.push('\n' + '  '.repeat(depth));
  const blank = (c: string | undefined) => c === ' ' || c === '\t' || c === '\n' || c === '\r';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      out.push(c);
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (blank(c)) continue;
    if (c === '"') {
      inString = true;
      out.push(c);
    } else if (c === '{' || c === '[') {
      out.push(c);
      let j = i + 1;
      while (j < text.length && blank(text[j])) j++;
      if (text[j] === (c === '{' ? '}' : ']')) {
        out.push(text[j]);
        i = j;
      } else {
        depth++;
        newline();
      }
    } else if (c === '}' || c === ']') {
      depth--;
      newline();
      out.push(c);
    } else if (c === ',') {
      out.push(c);
      newline();
    } else if (c === ':') out.push(': ');
    else out.push(c);
  }
  return out.join('');
};

/** A web page, drawn in a frame that runs nothing it carries. */
export const isHtml = (name: string): boolean => ['html', 'htm'].includes(extension(name));

export const isPdf = (name: string): boolean => extension(name) === 'pdf';

/** The videos the viewer plays (board drive-video-player 01, Q1 A); a browser that can't decode one says so. */
export const isVideo = (name: string): boolean => ['mp4', 'm4v', 'mov', 'webm', 'mkv'].includes(extension(name));

export interface SentDriveVideo {
  path: string;
  name: string;
}

const SENT_VIDEO_PREFIXES = ['/home/orbit/Drive/', '~/Drive/', '/run/orbit-drive/drive/'] as const;
const SENT_VIDEO_EXTS = new Set(['mp4', 'm4v', 'mov', 'webm', 'mkv', '3gp']);
const isWs = (ch: string | undefined): boolean => ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';

/**
 * Extracts Drive video paths from a sent user turn's text and strips any trailing ones (appended by native
 * `withDriveVideoPaths` or the Drive picker) so sent Drive videos play above the bubble instead of showing raw paths.
 */
export function extractSentDriveVideos(text: string): { videos: SentDriveVideo[]; text: string } {
  if (text.trimStart().startsWith('!')) return { videos: [], text };
  const videos: SentDriveVideo[] = [];
  const seen = new Set<string>();
  const spans: Array<{ start: number; end: number }> = [];
  let inFence = false;
  let lineStart = 0;
  while (lineStart < text.length) {
    let lineEnd = lineStart;
    while (lineEnd < text.length && text[lineEnd] !== '\n' && text[lineEnd] !== '\r') lineEnd += 1;
    const trimmed = text.slice(lineStart, lineEnd).replace(/^[ \t]+/, '');
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      inFence = !inFence;
    } else if (!inFence) {
      let pos = lineStart;
      while (pos < lineEnd) {
        const atBoundary = pos === lineStart || isWs(text[pos - 1]);
        const prefix = atBoundary ? SENT_VIDEO_PREFIXES.find((p) => text.startsWith(p, pos)) : undefined;
        if (prefix) {
          const bodyStart = pos + prefix.length;
          let limit = lineEnd;
          const backtick = text.indexOf('`', bodyStart);
          if (backtick >= 0 && backtick < limit) limit = backtick;
          for (const nextPrefix of SENT_VIDEO_PREFIXES) {
            const nextIdx = text.indexOf(nextPrefix, bodyStart);
            if (nextIdx >= 0 && nextIdx < limit) limit = nextIdx;
          }
          let matchedEnd = -1;
          let search = bodyStart;
          while (search < limit) {
            const dot = text.indexOf('.', search);
            if (dot < 0 || dot >= limit) break;
            const afterDot = dot + 1;
            let extEnd = afterDot;
            while (extEnd < limit && !isWs(text[extEnd])) extEnd += 1;
            const candidateExt = text.slice(afterDot, extEnd).toLowerCase();
            if (candidateExt && SENT_VIDEO_EXTS.has(candidateExt) && (extEnd === lineEnd || isWs(text[extEnd]))) {
              const rawRel = text.slice(bodyStart, extEnd);
              const parts = rawRel.split('/');
              if (parts.length > 0 && parts.every((p) => p.length > 0 && p !== '.' && p !== '..')) {
                const drivePath = `/${parts.join('/')}`;
                if (!seen.has(drivePath)) {
                  seen.add(drivePath);
                  videos.push({ path: drivePath, name: parts[parts.length - 1]! });
                }
                spans.push({ start: pos, end: extEnd });
                matchedEnd = extEnd;
                break;
              }
            }
            search = afterDot;
          }
          pos = matchedEnd >= 0 ? matchedEnd : bodyStart;
          continue;
        }
        pos += 1;
      }
    }
    lineStart = lineEnd;
    while (lineStart < text.length && (text[lineStart] === '\n' || text[lineStart] === '\r')) lineStart += 1;
  }
  if (spans.length === 0) return { videos: [], text };
  let cut = text.length;
  let trimmedEnd = cut;
  while (trimmedEnd > 0 && isWs(text[trimmedEnd - 1])) trimmedEnd -= 1;
  while (spans.length > 0 && spans[spans.length - 1]!.end === trimmedEnd) {
    const last = spans.pop()!;
    cut = last.start;
    while (cut > 0 && isWs(text[cut - 1])) cut -= 1;
    trimmedEnd = cut;
  }
  return { videos, text: text.slice(0, cut) };
}

/** Whether Drive can show a file at all: a picture, a video, Markdown, a PDF, a web page, or text or code. */
export const hasPreview = (name: string): boolean =>
  pictureType(name) != null || isVideo(name) || isMarkdown(name) || isPdf(name) || isHtml(name) || isText(name);

/** highlight.js's name (from its common set) for the code a file holds; null for plain text, which is not coloured. */
const CODE: Record<string, string> = {
  json: 'json', jsonl: 'json', ndjson: 'json', yaml: 'yaml', yml: 'yaml', toml: 'ini', ini: 'ini', cfg: 'ini',
  conf: 'ini', properties: 'ini', xml: 'xml', sql: 'sql', sh: 'bash', bash: 'bash', zsh: 'bash', py: 'python',
  rb: 'ruby', go: 'go', rs: 'rust', ts: 'typescript', tsx: 'typescript', js: 'javascript', jsx: 'javascript',
  mjs: 'javascript', cjs: 'javascript', css: 'css', scss: 'scss', less: 'less', swift: 'swift', kt: 'kotlin',
  kts: 'kotlin', java: 'java', c: 'c', h: 'c', cc: 'cpp', cpp: 'cpp', hpp: 'cpp', cs: 'csharp', php: 'php', lua: 'lua',
  r: 'r', pl: 'perl', diff: 'diff', patch: 'diff', graphql: 'graphql', makefile: 'makefile',
};
export const codeLanguage = (name: string): string | null => CODE[extension(name)] ?? CODE[name.toLowerCase()] ?? null;

/** A Markdown, text, code or HTML preview reads at most this much of the file. */
export const TEXT_PREVIEW_BYTES = 1024 * 1024;

/** A picture preview is read whole up to this size; a bigger one is downloaded rather than drawn. */
export const PICTURE_PREVIEW_BYTES = 30 * 1024 * 1024;

/** A PDF preview is read whole up to this size, like a picture. */
export const PDF_PREVIEW_BYTES = PICTURE_PREVIEW_BYTES;

/**
 * Whether "Delete for good" on a group ends a file's link with it (§9). A shared file in Trash has a paused link, and
 * `trashGroupOf` says which group each such file went in (a file deep in a deleted folder is not one of its top items).
 */
export function groupEndsALink(
  group: DriveTrashGroup,
  links: readonly DriveShareLink[],
  trashGroupOf: ReadonlyMap<string, string | null>,
): boolean {
  if (group.version) {
    // A replaced version can be the one a link is pinned to only when the link no longer pins the current one.
    return links.some((link) => link.root.id === group.version!.entryId && !link.root.pinnedIsCurrent);
  }
  return links.some(
    (link) => trashGroupOf.get(link.root.id) === group.id || group.items.some((item) => item.id === link.root.id),
  );
}

/** The words a refusal is shown with: the server's own sentence. */
export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
