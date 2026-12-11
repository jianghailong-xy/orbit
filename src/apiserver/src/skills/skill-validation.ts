import { BadRequestException } from '@nestjs/common';
import type { SkillCompatWarningDto, SkillFileInputDto } from '@orbit/shared';
import { createHash } from 'node:crypto';
import path from 'node:path';

export const SKILL_SLUG_RE = /^[a-z0-9][a-z0-9-]*$/;
export const SKILL_SLUG_MAX_LENGTH = 100;
export const SKILL_NAME_MAX_LENGTH = 200;
export const SKILL_DESCRIPTION_MAX_LENGTH = 2000;
export const SKILL_SUMMARY_MAX_LENGTH = 500;

export const SKILL_MAX_FILES = 200;
export const SKILL_MAX_FILE_BYTES = 5 * 1024 * 1024; // 5 MiB per file
export const SKILL_MAX_TOTAL_BYTES = 20 * 1024 * 1024; // 20 MiB per skill version
export const SKILL_MAX_PATH_LENGTH = 512;

export const SKILL_ENTRYPOINT_PATH = 'SKILL.md';

/** Frontmatter keys specific to Claude Code that are not portable across all Orbit engines. */
export const CLAUDE_ONLY_FRONTMATTER_KEYS: ReadonlySet<string> = new Set([
  'allowed-tools',
  'allowedTools',
  'context',
  'agent',
  'model',
  'user-invocable',
  'userInvocable',
  'disable-model-invocation',
  'disableModelInvocation',
  'argument-hint',
  'argumentHint',
  'hooks',
]);

const EXTENSION_MIME_MAP: Readonly<Record<string, string>> = {
  '.md': 'text/markdown; charset=utf-8',
  '.markdown': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.yaml': 'application/yaml; charset=utf-8',
  '.yml': 'application/yaml; charset=utf-8',
  '.toml': 'application/toml; charset=utf-8',
  '.sh': 'text/x-shellscript; charset=utf-8',
  '.bash': 'text/x-shellscript; charset=utf-8',
  '.zsh': 'text/x-shellscript; charset=utf-8',
  '.py': 'text/x-python; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.ts': 'text/typescript; charset=utf-8',
  '.mts': 'text/typescript; charset=utf-8',
  '.go': 'text/x-go; charset=utf-8',
  '.rs': 'text/x-rust; charset=utf-8',
  '.sql': 'application/sql; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
};

export interface ParsedSkillFrontmatter {
  hasFrontmatter: boolean;
  frontmatter: Record<string, unknown>;
  body: string;
  parseError?: string;
}

export interface PreparedSkillFile {
  relPath: string;
  bytes: Buffer;
  sizeBytes: number;
  mimeType: string;
  executable: boolean;
}

export interface PreparedSkillSnapshot {
  files: PreparedSkillFile[];
  totalBytes: number;
  fileCount: number;
  frontmatter: Record<string, unknown>;
  compatWarnings: SkillCompatWarningDto[];
  derivedName: string | null;
  derivedDescription: string | null;
}

export function assertValidSkillSlug(raw: string): string {
  const slug = raw.trim();
  if (!slug || slug.length > SKILL_SLUG_MAX_LENGTH || !SKILL_SLUG_RE.test(slug)) {
    throw new BadRequestException(
      `Skill slug must match ^[a-z0-9][a-z0-9-]*$ and be at most ${SKILL_SLUG_MAX_LENGTH} characters`,
    );
  }
  return slug;
}

export function assertValidSkillName(raw: string): string {
  const name = raw.trim();
  if (!name) throw new BadRequestException('Skill name must not be empty');
  if (name.length > SKILL_NAME_MAX_LENGTH) {
    throw new BadRequestException(`Skill name must be at most ${SKILL_NAME_MAX_LENGTH} characters`);
  }
  return name;
}

export function assertValidSkillDescription(raw: string | null | undefined): string | null {
  if (raw === undefined || raw === null) return null;
  const trimmed = raw.trim();
  if (trimmed.length > SKILL_DESCRIPTION_MAX_LENGTH) {
    throw new BadRequestException(`Skill description must be at most ${SKILL_DESCRIPTION_MAX_LENGTH} characters`);
  }
  return trimmed.length > 0 ? trimmed : null;
}

export function assertValidSkillSummary(raw: string | null | undefined): string | null {
  if (raw === undefined || raw === null) return null;
  const trimmed = raw.trim();
  if (trimmed.length > SKILL_SUMMARY_MAX_LENGTH) {
    throw new BadRequestException(`Version summary must be at most ${SKILL_SUMMARY_MAX_LENGTH} characters`);
  }
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Validate a file's relative path inside a skill directory. Rejects absolute paths, Windows drive
 * prefixes, backslashes, control characters, empty segments, `.` and `..` path traversal segments.
 */
export function assertValidSkillRelPath(relPath: string): string {
  if (typeof relPath !== 'string' || relPath.length === 0) {
    throw new BadRequestException('Skill file path must not be empty');
  }
  if (relPath.length > SKILL_MAX_PATH_LENGTH) {
    throw new BadRequestException(`Skill file path exceeds ${SKILL_MAX_PATH_LENGTH} characters: ${relPath.slice(0, 64)}`);
  }
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(relPath)) {
    throw new BadRequestException(`Skill file path contains control characters: ${JSON.stringify(relPath)}`);
  }
  if (relPath.startsWith('/') || relPath.startsWith('\\') || /^[a-zA-Z]:/.test(relPath)) {
    throw new BadRequestException(`Skill file path must be relative, not absolute: ${JSON.stringify(relPath)}`);
  }
  if (relPath.includes('\\')) {
    throw new BadRequestException(`Skill file path must use forward slashes (/): ${JSON.stringify(relPath)}`);
  }
  const segments = relPath.split('/');
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') {
      throw new BadRequestException(`Skill file path contains an invalid or traversal segment: ${JSON.stringify(relPath)}`);
    }
  }
  return relPath;
}

export function inferSkillFileMimeType(relPath: string, isBinary: boolean): string {
  const ext = path.posix.extname(relPath).toLowerCase();
  if (ext && ext in EXTENSION_MIME_MAP) return EXTENSION_MIME_MAP[ext];
  return isBinary ? 'application/octet-stream' : 'text/plain; charset=utf-8';
}

function parseYamlScalar(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed === '' || trimmed === '~' || trimmed === 'null') return null;
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed);
    if (Number.isFinite(num)) return num;
  }
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  if ((trimmed.startsWith('[') && trimmed.endsWith(']')) || (trimmed.startsWith('{') && trimmed.endsWith('}'))) {
    try {
      return JSON.parse(trimmed);
    } catch {
      if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
        const inner = trimmed.slice(1, -1).trim();
        if (!inner) return [];
        return inner.split(',').map((item) => parseYamlScalar(item));
      }
      return trimmed;
    }
  }
  // Strip trailing inline comment preceded by whitespace when unquoted.
  const commentIdx = trimmed.search(/\s+#/);
  if (commentIdx >= 0) return parseYamlScalar(trimmed.slice(0, commentIdx));
  return trimmed;
}

function indentOf(line: string): number {
  let i = 0;
  while (i < line.length && line[i] === ' ') i++;
  return i;
}

function parseYamlBlock(lines: string[], startIdx: number, baseIndent: number): { value: Record<string, unknown>; nextIdx: number; error?: string } {
  const result: Record<string, unknown> = {};
  let i = startIdx;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) {
      i++;
      continue;
    }
    const indent = indentOf(line);
    if (indent < baseIndent) break;
    if (indent > baseIndent) {
      return { value: result, nextIdx: i, error: `Unexpected indentation at frontmatter line ${i + 1}` };
    }
    if (line.includes('\t') && line.slice(0, indent + 1).includes('\t')) {
      return { value: result, nextIdx: i, error: `Tabs are not valid YAML indentation at frontmatter line ${i + 1}` };
    }

    const match = trimmed.match(/^([A-Za-z0-9_.-]+)\s*:(.*)$/);
    if (!match) {
      return { value: result, nextIdx: i, error: `Invalid YAML mapping entry at frontmatter line ${i + 1}` };
    }
    const key = match[1];
    const rest = match[2].trim();
    i++;

    // Block scalar (`|`, `>`, `|-`, `>-`, `|+`, `>+`).
    if (/^[|>][+-]?$/.test(rest)) {
      const folded = rest.startsWith('>');
      const chomp = rest.endsWith('-') ? 'strip' : rest.endsWith('+') ? 'keep' : 'clip';
      const blockLines: string[] = [];
      let blockIndent: number | null = null;
      while (i < lines.length) {
        const next = lines[i];
        if (next.trim() === '') {
          blockLines.push('');
          i++;
          continue;
        }
        const nextIndent = indentOf(next);
        if (nextIndent <= baseIndent) break;
        if (blockIndent === null) blockIndent = nextIndent;
        blockLines.push(next.slice(Math.min(blockIndent, nextIndent)));
        i++;
      }
      while (blockLines.length > 0 && blockLines[blockLines.length - 1] === '' && chomp !== 'keep') {
        blockLines.pop();
      }
      let text = folded ? blockLines.join(' ').replace(/\s+/g, ' ').trim() : blockLines.join('\n');
      if (chomp === 'clip' && text.length > 0 && !folded) text += '\n';
      result[key] = text;
      continue;
    }

    if (rest.length > 0) {
      result[key] = parseYamlScalar(rest);
      continue;
    }

    // Empty value on this line: look ahead for a nested sequence or nested mapping.
    let peek = i;
    while (peek < lines.length && (lines[peek].trim() === '' || lines[peek].trim().startsWith('#'))) peek++;
    if (peek >= lines.length || indentOf(lines[peek]) <= baseIndent) {
      result[key] = null;
      continue;
    }

    const childIndent = indentOf(lines[peek]);
    const childTrimmed = lines[peek].trim();
    if (childTrimmed.startsWith('- ') || childTrimmed === '-') {
      const items: unknown[] = [];
      i = peek;
      while (i < lines.length) {
        const cur = lines[i];
        const curTrim = cur.trim();
        if (curTrim === '' || curTrim.startsWith('#')) {
          i++;
          continue;
        }
        const curIndent = indentOf(cur);
        if (curIndent < childIndent) break;
        if (curIndent === childIndent && (curTrim.startsWith('- ') || curTrim === '-')) {
          items.push(parseYamlScalar(curTrim.slice(1).trim()));
          i++;
        } else {
          break;
        }
      }
      result[key] = items;
    } else {
      const nested = parseYamlBlock(lines, peek, childIndent);
      if (nested.error) return { value: result, nextIdx: nested.nextIdx, error: nested.error };
      result[key] = nested.value;
      i = nested.nextIdx;
    }
  }

  return { value: result, nextIdx: i };
}

/**
 * Parse YAML frontmatter from a `SKILL.md` file.
 * Supports standard `---` delimited YAML frontmatter (scalars, lists, nested maps, block scalars).
 */
export function parseSkillFrontmatter(skillMdText: string): ParsedSkillFrontmatter {
  const normalized = skillMdText.replace(/^\uFEFF/, '');
  const lines = normalized.split(/\r?\n/);
  if (lines.length === 0 || lines[0].trim() !== '---') {
    return { hasFrontmatter: false, frontmatter: {}, body: normalized };
  }

  let endIdx = -1;
  for (let i = 1; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed === '---' || trimmed === '...') {
      endIdx = i;
      break;
    }
  }
  if (endIdx === -1) {
    return {
      hasFrontmatter: false,
      frontmatter: {},
      body: normalized,
      parseError: 'SKILL.md starts with a YAML frontmatter delimiter (---) but has no closing delimiter.',
    };
  }

  const fmLines = lines.slice(1, endIdx);
  const body = lines.slice(endIdx + 1).join('\n');
  const parsed = parseYamlBlock(fmLines, 0, 0);
  if (parsed.error) {
    return {
      hasFrontmatter: true,
      frontmatter: parsed.value,
      body,
      parseError: `SKILL.md frontmatter could not be parsed cleanly: ${parsed.error}.`,
    };
  }
  return {
    hasFrontmatter: true,
    frontmatter: parsed.value,
    body,
  };
}

/**
 * Produce cross-engine compatibility lint warnings for a parsed `SKILL.md`.
 */
export function lintSkillFrontmatter(parsed: ParsedSkillFrontmatter): SkillCompatWarningDto[] {
  const warnings: SkillCompatWarningDto[] = [];

  if (parsed.parseError) {
    warnings.push({
      code: 'INVALID_FRONTMATTER',
      message: parsed.parseError,
    });
  }

  if (!parsed.hasFrontmatter) {
    if (!parsed.parseError) {
      warnings.push({
        code: 'MISSING_FRONTMATTER',
        message: 'SKILL.md is missing YAML frontmatter (recommended keys: name, description).',
      });
    }
    return warnings;
  }

  const fm = parsed.frontmatter;
  if (typeof fm.name !== 'string' || fm.name.trim().length === 0) {
    warnings.push({
      code: 'MISSING_NAME',
      key: 'name',
      message: 'SKILL.md frontmatter is missing a non-empty "name" field.',
    });
  }
  if (typeof fm.description !== 'string' || fm.description.trim().length === 0) {
    warnings.push({
      code: 'MISSING_DESCRIPTION',
      key: 'description',
      message: 'SKILL.md frontmatter is missing a non-empty "description" field; some engines use it for discovery.',
    });
  }

  for (const key of Object.keys(fm)) {
    if (CLAUDE_ONLY_FRONTMATTER_KEYS.has(key)) {
      warnings.push({
        code: 'CLAUDE_ONLY_KEY',
        key,
        message: `Frontmatter key "${key}" is Claude Code-specific and will be ignored by other engines.`,
      });
    }
  }

  return warnings;
}

/**
 * Compute a deterministic SHA-256 manifest digest over a skill version's file list.
 * Files are sorted lexicographically by `relPath` so insertion order never affects the hash.
 */
export function computeSkillManifestSha256(
  files: ReadonlyArray<{ relPath: string; sha256: string; sizeBytes: number; executable: boolean }>,
): string {
  const sorted = [...files].sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));
  const payload = sorted
    .map((f) => `${f.relPath}\0${f.sha256}\0${f.sizeBytes}\0${f.executable ? '1' : '0'}\n`)
    .join('');
  return createHash('sha256').update(payload, 'utf8').digest('hex');
}

function decodeSkillFileInput(input: SkillFileInputDto): { bytes: Buffer; isBinary: boolean } {
  const hasContent = typeof input.content === 'string';
  const hasBase64 = typeof input.contentBase64 === 'string';
  if (hasContent === hasBase64) {
    throw new BadRequestException(
      `Skill file ${JSON.stringify(input.relPath)} must provide exactly one of "content" or "contentBase64"`,
    );
  }
  if (hasContent) {
    return { bytes: Buffer.from(input.content!, 'utf8'), isBinary: false };
  }
  const normalized = input.contentBase64!.replace(/\s+/g, '');
  if (normalized.length > 0 && !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(normalized)) {
    throw new BadRequestException(`Skill file ${JSON.stringify(input.relPath)} has invalid base64 content`);
  }
  return { bytes: Buffer.from(normalized, 'base64'), isBinary: true };
}

/**
 * Validate and decode all files of a skill version publish request before persisting blobs or DB rows.
 */
export function prepareSkillFiles(inputs: readonly SkillFileInputDto[]): PreparedSkillSnapshot {
  if (!Array.isArray(inputs) || inputs.length === 0) {
    throw new BadRequestException('At least one file (including SKILL.md) is required');
  }
  if (inputs.length > SKILL_MAX_FILES) {
    throw new BadRequestException(`Skill version exceeds maximum file count (${SKILL_MAX_FILES})`);
  }

  const seenExact = new Set<string>();
  const seenLower = new Set<string>();
  const prepared: PreparedSkillFile[] = [];
  let totalBytes = 0;
  let skillMdFile: PreparedSkillFile | null = null;

  for (const input of inputs) {
    const relPath = assertValidSkillRelPath(input.relPath);
    if (seenExact.has(relPath)) {
      throw new BadRequestException(`Duplicate file path in skill version: ${JSON.stringify(relPath)}`);
    }
    const lower = relPath.toLowerCase();
    if (seenLower.has(lower)) {
      throw new BadRequestException(
        `Case-colliding file path in skill version (not portable across macOS/Windows): ${JSON.stringify(relPath)}`,
      );
    }
    seenExact.add(relPath);
    seenLower.add(lower);

    const { bytes, isBinary } = decodeSkillFileInput(input);
    if (bytes.length > SKILL_MAX_FILE_BYTES) {
      throw new BadRequestException(
        `Skill file ${JSON.stringify(relPath)} exceeds maximum single-file size (${SKILL_MAX_FILE_BYTES} bytes)`,
      );
    }
    totalBytes += bytes.length;
    if (totalBytes > SKILL_MAX_TOTAL_BYTES) {
      throw new BadRequestException(
        `Skill version total size exceeds maximum allowed (${SKILL_MAX_TOTAL_BYTES} bytes)`,
      );
    }

    const mimeType = typeof input.mimeType === 'string' && input.mimeType.trim().length > 0
      ? input.mimeType.trim().slice(0, 200)
      : inferSkillFileMimeType(relPath, isBinary);

    const file: PreparedSkillFile = {
      relPath,
      bytes,
      sizeBytes: bytes.length,
      mimeType,
      executable: input.executable === true,
    };
    prepared.push(file);
    if (relPath === SKILL_ENTRYPOINT_PATH) skillMdFile = file;
  }

  if (!skillMdFile) {
    throw new BadRequestException(`Skill version must include a root ${SKILL_ENTRYPOINT_PATH} file`);
  }
  if (skillMdFile.bytes.includes(0)) {
    throw new BadRequestException(`${SKILL_ENTRYPOINT_PATH} must be a UTF-8 text file without NUL bytes`);
  }

  const skillMdText = skillMdFile.bytes.toString('utf8');
  const parsed = parseSkillFrontmatter(skillMdText);
  const compatWarnings = lintSkillFrontmatter(parsed);

  prepared.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));

  const derivedName = typeof parsed.frontmatter.name === 'string' && parsed.frontmatter.name.trim().length > 0
    ? parsed.frontmatter.name.trim().slice(0, SKILL_NAME_MAX_LENGTH)
    : null;
  const derivedDescription = typeof parsed.frontmatter.description === 'string' && parsed.frontmatter.description.trim().length > 0
    ? parsed.frontmatter.description.trim().slice(0, SKILL_DESCRIPTION_MAX_LENGTH)
    : null;

  return {
    files: prepared,
    totalBytes,
    fileCount: prepared.length,
    frontmatter: parsed.frontmatter,
    compatWarnings,
    derivedName,
    derivedDescription,
  };
}
