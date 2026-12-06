// How a file sent in the conversation is labelled (docs/mocks/chat-file-attachment, option A): the
// badge on its icon, the kind under its name, and the icon's tone. The extension decides first — a
// `.log` arrives as text/plain, and "Log file" says more — then the MIME type. The same table is
// OrbitKit `FileKind` and Android `FileKind`; `shared/src/file-kind.fixture.json` holds all three to it.

export type FileTone = 'grey' | 'red' | 'brown' | 'green' | 'blue';

export interface FileKind {
  badge: string;
  kind: string;
  tone: FileTone;
}

export const UNTITLED_FILE = 'Untitled file';

const KINDS: [kind: string, tone: FileTone, extensions: string[]][] = [
  ['Text file', 'grey', ['txt', 'text']],
  ['Log file', 'grey', ['log']],
  ['Markdown', 'grey', ['md', 'markdown', 'mdown', 'mkd']],
  ['PDF document', 'red', ['pdf']],
  ['Archive', 'brown', ['zip', 'gz', 'tgz', 'tar', 'bz2', 'xz', '7z', 'rar']],
  ['Spreadsheet', 'green', ['csv', 'tsv', 'xls', 'xlsx', 'numbers', 'ods']],
  ['Document', 'grey', ['doc', 'docx', 'pages', 'rtf', 'odt']],
  ['Presentation', 'grey', ['ppt', 'pptx', 'key', 'odp']],
  ['JSON', 'blue', ['json', 'jsonl']],
  ['YAML', 'blue', ['yaml', 'yml']],
  ['TOML', 'blue', ['toml']],
  ['XML', 'blue', ['xml']],
  ['HTML', 'blue', ['html', 'htm']],
  ['CSS', 'blue', ['css']],
  ['JavaScript', 'blue', ['js', 'mjs', 'cjs', 'jsx']],
  ['TypeScript', 'blue', ['ts', 'tsx']],
  ['Python', 'blue', ['py']],
  ['Go', 'blue', ['go']],
  ['Rust', 'blue', ['rs']],
  ['Swift', 'blue', ['swift']],
  ['Kotlin', 'blue', ['kt', 'kts']],
  ['Java', 'blue', ['java']],
  ['C', 'blue', ['c', 'h']],
  ['C++', 'blue', ['cpp', 'cc', 'hpp']],
  ['Ruby', 'blue', ['rb']],
  ['Shell script', 'blue', ['sh', 'bash', 'zsh']],
  ['SQL', 'blue', ['sql']],
  ['Patch', 'blue', ['patch', 'diff']],
];

const BY_EXTENSION = new Map(KINDS.flatMap(([kind, tone, exts]) => exts.map((ext) => [ext, { kind, tone }] as const)));

const BY_MIME: Record<string, { badge: string; kind: string; tone: FileTone }> = {
  'application/pdf': { badge: 'PDF', kind: 'PDF document', tone: 'red' },
  'application/zip': { badge: 'ZIP', kind: 'Archive', tone: 'brown' },
  'application/gzip': { badge: 'GZ', kind: 'Archive', tone: 'brown' },
  'application/json': { badge: 'JSON', kind: 'JSON', tone: 'blue' },
  'text/csv': { badge: 'CSV', kind: 'Spreadsheet', tone: 'green' },
  'text/markdown': { badge: 'MD', kind: 'Markdown', tone: 'grey' },
  'text/plain': { badge: 'TXT', kind: 'Text file', tone: 'grey' },
};

const BY_MIME_FAMILY: Record<string, string> = { text: 'Text file', image: 'Image', audio: 'Audio', video: 'Video' };

/** The extension a name ends in, lower-cased: none for a dotfile like `.env` or a name without one. */
function extensionOf(name: string | null | undefined): string | null {
  if (!name) return null;
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return null;
  const ext = name.slice(dot + 1).toLowerCase();
  return /^[a-z0-9]{1,8}$/.test(ext) ? ext : null;
}

export function fileKind(name: string | null | undefined, mime: string | null | undefined): FileKind {
  const ext = extensionOf(name);
  const type = mime?.split(';')[0].trim().toLowerCase() ?? '';
  const byMime = BY_MIME[type];
  const badge = ext && ext.length <= 5 ? ext.toUpperCase() : byMime?.badge ?? 'FILE';
  const known = (ext && BY_EXTENSION.get(ext)) || byMime;
  if (known) return { badge, kind: known.kind, tone: known.tone };
  return { badge, kind: BY_MIME_FAMILY[type.split('/')[0]] ?? 'File', tone: 'grey' };
}
