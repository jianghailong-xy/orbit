import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

/**
 * The census of what changes an account's stored usage (docs/drive-usage-snapshot-change-plan.md §B1.6): every method
 * in the tree that writes a row the stored figures count — the Drive's, Trash's and the attachments' share
 * (`other_bytes`, migration 2197) — and how it marks them out of date.
 *
 * The scan is the one common/db-write-inventory.spec.ts runs: every non-spec `.ts` under src, comments blanked, each
 * line attributed to `<file>#<method>` by the same declaration patterns. A line is a Drive usage write when it
 *   - writes drive_version_chunk, drive_staging_chunk, drive_version or drive_staging through Prisma or raw SQL;
 *   - deletes drive_entry rows (their versions and chunk rows go by cascade);
 *   - writes `trashedAt` / `trashGroupId` of a drive_entry through Prisma, or `trashed_at` in a raw UPDATE: Trash's
 *     bytes move with them (D4);
 *   - makes or deletes attachment rows, through Prisma or raw SQL;
 *   - writes what the attachments' share reads of a row: `sha256`, `expiredAt`, `sizeBytes` or `ownerId` in a Prisma
 *     update's `data`, or those columns in a raw UPDATE's SET;
 *   - deletes session, conversation_turn or task rows: their attachments go by cascade (`Attachment.session`, `.turn`,
 *     `.task`).
 * The set found must equal DRIVE_USAGE_WRITERS below. A new writer, or one that moved, fails here until it is declared:
 * flagged by the public method(s) whose committed transaction it runs in, which call flagDriveUsage after it, or exempt
 * with the reason it moves no byte.
 */

const SRC = path.resolve(__dirname, '../../src');

type Declared = { flaggedBy: readonly string[] } | { exempt: string };

const DRIVE = 'drive/drive.service.ts';
const FILES = 'files/files.service.ts';
const SESSIONS = 'sessions/sessions.service.ts';
const TASKS = 'tasks/tasks.service.ts';
const DRIVE_USAGE_WRITERS: Record<string, Declared> = {
  [`${DRIVE}#commit`]: { flaggedBy: [`${DRIVE}#commit`] },
  [`${DRIVE}#finishCommit`]: { flaggedBy: [`${DRIVE}#commit`] },
  [`${DRIVE}#insertChunks`]: { flaggedBy: [`${DRIVE}#commit`] },
  [`${DRIVE}#createInTrash`]: { flaggedBy: [`${DRIVE}#commit`] },
  [`${DRIVE}#replaceVersion`]: { flaggedBy: [`${DRIVE}#commit`, `${DRIVE}#rename`, `${DRIVE}#restoreGroup`, `${DRIVE}#restoreVersion`] },
  [`${DRIVE}#renameOnto`]: { flaggedBy: [`${DRIVE}#rename`] },
  [`${DRIVE}#moveToTrash`]: { flaggedBy: [`${DRIVE}#moveToTrash`] },
  [`${DRIVE}#markUnder`]: { flaggedBy: [`${DRIVE}#moveToTrash`, `${DRIVE}#finishTrash`] },
  [`${DRIVE}#restoreGroup`]: { flaggedBy: [`${DRIVE}#restoreGroup`] },
  [`${DRIVE}#restoreItem`]: { flaggedBy: [`${DRIVE}#restoreItem`] },
  [`${DRIVE}#restoreUnder`]: { flaggedBy: [`${DRIVE}#restoreGroup`, `${DRIVE}#restoreItem`] },
  [`${DRIVE}#restoreAsCurrent`]: { flaggedBy: [`${DRIVE}#restoreGroup`, `${DRIVE}#restoreVersion`] },
  [`${DRIVE}#restoreVersion`]: { flaggedBy: [`${DRIVE}#restoreVersion`] },
  [`${DRIVE}#deleteTrashLeaves`]: { flaggedBy: [`${DRIVE}#deleteGroup`, `${DRIVE}#emptyTrash`] },
  [`${DRIVE}#deleteTrashVersions`]: { flaggedBy: [`${DRIVE}#deleteGroup`, `${DRIVE}#emptyTrash`] },
  [`${DRIVE}#deleteVersion`]: { flaggedBy: [`${DRIVE}#deleteVersion`] },
  'drive/drive-chunks.service.ts#holdChunk': { flaggedBy: ['drive/drive-chunks.service.ts#holdChunk'] },
  'drive/drive-direct.service.ts#grant': { exempt: 'touched_at only: a HELD chunk is written, and flagged, by holdChunk' },
  'drive/drive-uploads.service.ts#abandon': { flaggedBy: ['drive/drive-uploads.service.ts#abandon'] },
  'files/file-retention-sweep.ts#removeIdleStagings': { flaggedBy: ['files/file-retention-sweep.ts#removeIdleStagings'] },

  [`${DRIVE}#createFile`]: { exempt: 'an empty first version: no chunk row' },
  'drive/drive-chunks.service.ts#openStaging': { exempt: 'a staging with no chunk yet' },
  'drive/runner-drive.controller.ts#keepalive': { exempt: 'touched_at and dirty only' },
  [`${DRIVE}#removeEmptyFolder`]: {
    exempt: 'an empty folder, or one whose every item is already in Trash: it refuses a folder with a live entry or an open upload',
  },
  'users/account-purge.ts#eraseRows': { exempt: 'the account goes, and its drive_usage row with it (ON DELETE CASCADE)' },

  // The attachments' share: every upload door ends in createAttachment.
  [`${FILES}#createAttachment`]: { flaggedBy: [`${FILES}#createAttachment`] },
  [`${FILES}#createBundle`]: { flaggedBy: [`${FILES}#createBundle`] },
  [`${FILES}#referenceOf`]: { flaggedBy: [`${FILES}#referenceOf`] },
  [`${FILES}#setPinned`]: { flaggedBy: [`${FILES}#setPinned`] },
  [`${FILES}#deleteEverywhere`]: { flaggedBy: [`${FILES}#deleteEverywhere`] },
  'files/file-retention-sweep.ts#tombstoneDue': { flaggedBy: ['files/file-retention-sweep.ts#tombstoneDue'] },
  'attachments/attachments.service.ts#removeTaskInput': { flaggedBy: ['attachments/attachments.service.ts#removeTaskInput'] },
  'feishu/feishu-attachments.ts#discard': { flaggedBy: ['feishu/feishu-attachments.ts#discard'] },
  [`${SESSIONS}#assertLinkableAttachments`]: { flaggedBy: [`${SESSIONS}#createTurn`, `${SESSIONS}#interrupt`, `${SESSIONS}#resume`] },
  [`${SESSIONS}#persistLegacyArtifactAttachment`]: { flaggedBy: [`${SESSIONS}#persistLegacyArtifactAttachment`] },
  [`${SESSIONS}#readWorktreeArtifact`]: { flaggedBy: [`${SESSIONS}#readWorktreeArtifact`] },
  [`${SESSIONS}#purge`]: { flaggedBy: [`${SESSIONS}#purge`] },
  'sessions/auto-retry.service.ts#copyAttachments': { flaggedBy: ['sessions/auto-retry.service.ts#copyAttachments'] },
  'sessions/auto-retry.service.ts#discardCopies': { flaggedBy: ['sessions/auto-retry.service.ts#discardCopies'] },
  [`${TASKS}#copyAttachmentsToTask`]: { flaggedBy: [`${TASKS}#create`, `${TASKS}#createManyPass`] },
  [`${TASKS}#copyTaskAttachments`]: { flaggedBy: [`${TASKS}#copyTaskAttachments`] },
  [`${TASKS}#discardTaskAttachmentCopies`]: { flaggedBy: [`${TASKS}#discardTaskAttachmentCopies`] },
  [`${TASKS}#deleteAndStopRuns`]: { flaggedBy: [`${TASKS}#deleteAndStopRuns`] },
  'realtime/reaper.service.ts#purgeTrash': { flaggedBy: ['realtime/reaper.service.ts#purgeTrash'] },
  'session-guests/session-guests.service.ts#endInvitation': { flaggedBy: ['session-guests/session-guests.service.ts#endInvitation'] },

  'sessions/withdrawn-turn-attachments.ts#deleteTurnsKeepingAttachments': {
    exempt: 'the turns\' files are taken off them first (turnId: null), so no attachment goes with a turn',
  },
  [`${SESSIONS}#awaitSteerWithdrawal`]: { exempt: 'a `withdraw` request turn: Orbit writes it, and no file is ever linked to one' },
  'sessions/session-request.ts#foldQueuedReplyTurnsInto': {
    exempt: 'a reply turn Orbit writes from another session\'s answer: words only, no file is ever linked to one',
  },
  'runner-api/background-job-wake.ts#foldQueuedWakeTurnsInto': {
    exempt: 'a wake turn Orbit writes for a background job: words only, no file is ever linked to one',
  },
  'runner-api/background-job-wake.ts#takeJobOffNextTurnQueue': {
    exempt: 'a wake turn Orbit writes for a background job: words only, no file is ever linked to one',
  },
  'auth/tenant-isolation-fixtures.ts#censusFixtures': { exempt: 'a spec\'s fixture rows, in a database the spec made' },
  'tasks/task-completion-test-helper.ts#completeHumanTaskForPgTest': { exempt: 'a spec helper: it deletes the verifier task a spec\'s own completion made' },
};

/** The same declaration patterns as common/db-write-inventory.spec.ts. */
const METHOD =
  /^ {2}(?:private |protected |public |static |readonly |abstract )*(?:async )?(?:\*)?([A-Za-z0-9_$]+)\s*[(<]/;
const FUNCTION =
  /^export (?:async )?function ([A-Za-z0-9_$]+)|^(?:async )?function ([A-Za-z0-9_$]+)|^export const ([A-Za-z0-9_$]+)\s*[=:]/;
const NOT_A_METHOD = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'constructor', 'do', 'else', 'try']);

const COUNTED_MODEL_WRITE =
  /\.drive(?:VersionChunk|StagingChunk|Version|Staging)\.(?:create|createMany|createManyAndReturn|update|updateMany|updateManyAndReturn|upsert|delete|deleteMany)\(/;
const ENTRY_DELETE = /\.driveEntry\.(?:delete|deleteMany)\(/;
const ENTRY_WRITE = /\.driveEntry\.(?:create|createMany|update|updateMany|upsert)\(/;
const COUNTED_RAW_WRITE = /\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+"?drive_(?:version_chunk|staging_chunk|version|staging)"?(?![A-Za-z0-9_])/i;
const ENTRY_RAW_DELETE = /\bDELETE\s+FROM\s+"?drive_entry"?(?![A-Za-z0-9_])/i;
const ENTRY_RAW_UPDATE = /\bUPDATE\s+"?drive_entry"?(?![A-Za-z0-9_])/i;
const ATTACHMENT_ROWS = /\.attachment\.(?:create|createMany|createManyAndReturn|upsert|delete|deleteMany)\(/;
const ATTACHMENT_UPDATE = /\.attachment\.(?:update|updateMany|updateManyAndReturn)\(/;
const ATTACHMENT_COUNTED_FIELD = /\b(?:sha256|expiredAt|sizeBytes|ownerId)\b/;
const ATTACHMENT_RAW_ROWS = /\b(?:INSERT\s+INTO|DELETE\s+FROM)\s+"?attachment"?(?![A-Za-z0-9_])/i;
const ATTACHMENT_RAW_UPDATE = /\bUPDATE\s+"?attachment"?(?![A-Za-z0-9_])/i;
const ATTACHMENT_COUNTED_COLUMN = /\b(?:sha256|expired_at|size_bytes|owner_id)\b/;
const CASCADING_DELETE = /\.(?:session|conversationTurn|task)\.(?:delete|deleteMany)\(/;
const CASCADING_RAW_DELETE = /\bDELETE\s+FROM\s+"?(?:session|conversation_turn|task)"?(?![A-Za-z0-9_])/i;

function sources(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) sources(full, found);
    // Product code only: a spec's or an end-to-end harness's fixture rows are not a writer.
    else if (entry.name.endsWith('.ts') && !/\.(?:spec|e2e|d)\.ts$/.test(entry.name)) found.push(full);
  }
  return found;
}

/** Blank out comments without moving a line, as the inventory's scan does. */
function withoutComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
    .split('\n')
    .map((line) => (/^\s*(\/\/|\*)/.test(line) ? '' : line.replace(/\/\/.*$/, '')))
    .join('\n');
}

/** From `at` in `code`, the text up to the `)` that closes the call opened on that line. */
function callFrom(code: string, at: number): string {
  const open = code.indexOf('(', at);
  let depth = 0;
  for (let cursor = open; cursor < code.length; cursor += 1) {
    if (code[cursor] === '(') depth += 1;
    else if (code[cursor] === ')' && --depth === 0) return code.slice(at, cursor + 1);
  }
  return code.slice(at);
}

/** From `at` in `code`, the SQL up to the template's closing backtick. */
function sqlFrom(code: string, at: number): string {
  const end = code.indexOf('`', at);
  return code.slice(at, end < 0 ? undefined : end);
}

/** What a Prisma update call writes: its `data` object, or the whole call when `data` is not written out there. */
function dataOf(call: string): string {
  const data = /\bdata:\s*/.exec(call);
  if (!data) return call;
  const open = data.index + data[0].length;
  if (call[open] !== '{') return call;
  let depth = 0;
  for (let cursor = open; cursor < call.length; cursor += 1) {
    if (call[cursor] === '{') depth += 1;
    else if (call[cursor] === '}' && --depth === 0) return call.slice(open, cursor + 1);
  }
  return call;
}

/** What a raw UPDATE writes: its SET list, up to the FROM, WHERE or RETURNING that ends it. */
function setOf(sql: string): string {
  return /\bSET\b([\s\S]*?)(?:\bFROM\b|\bWHERE\b|\bRETURNING\b|$)/.exec(sql)?.[1] ?? sql;
}

interface Method {
  /** `<file>#<method>`. */
  at: string;
  /** Lines of the method, from its declaration to the next one (comments blanked). */
  lines: string[];
  /** Indexes into `lines` of the Drive usage writes found. */
  writes: number[];
}

function methodsOf(rel: string, source: string): Method[] {
  const code = withoutComments(source);
  const lines = code.split('\n');
  const rawLines = source.split('\n');
  const offsets: number[] = [];
  let offset = 0;
  for (const line of lines) {
    offsets.push(offset);
    offset += line.length + 1;
  }
  const methods: Method[] = [];
  let current: Method = { at: `${rel}#(module)`, lines: [], writes: [] };
  methods.push(current);
  lines.forEach((line, index) => {
    const declaration = rawLines[index];
    const asMethod = METHOD.exec(declaration);
    const asFunction = asMethod && !NOT_A_METHOD.has(asMethod[1]) ? null : FUNCTION.exec(declaration);
    const name = asMethod && !NOT_A_METHOD.has(asMethod[1]) ? asMethod[1] : asFunction ? (asFunction[1] ?? asFunction[2] ?? asFunction[3]) : null;
    if (name) {
      current = { at: `${rel}#${name}`, lines: [], writes: [] };
      methods.push(current);
    }
    const here = current.lines.length;
    current.lines.push(line);
    const at = offsets[index];
    const writes =
      COUNTED_MODEL_WRITE.test(line) ||
      ENTRY_DELETE.test(line) ||
      (ENTRY_WRITE.test(line) && /\b(?:trashedAt|trashGroupId)\b/.test(callFrom(code, at + line.search(ENTRY_WRITE)))) ||
      COUNTED_RAW_WRITE.test(line) ||
      ENTRY_RAW_DELETE.test(line) ||
      (ENTRY_RAW_UPDATE.test(line) && /\btrashed_at\b/.test(sqlFrom(code, at + line.search(ENTRY_RAW_UPDATE)))) ||
      ATTACHMENT_ROWS.test(line) ||
      (ATTACHMENT_UPDATE.test(line) && ATTACHMENT_COUNTED_FIELD.test(dataOf(callFrom(code, at + line.search(ATTACHMENT_UPDATE))))) ||
      ATTACHMENT_RAW_ROWS.test(line) ||
      (ATTACHMENT_RAW_UPDATE.test(line) && ATTACHMENT_COUNTED_COLUMN.test(setOf(sqlFrom(code, at + line.search(ATTACHMENT_RAW_UPDATE))))) ||
      CASCADING_DELETE.test(line) ||
      CASCADING_RAW_DELETE.test(line);
    if (writes) current.writes.push(here);
  });
  return methods;
}

const METHODS = new Map<string, Method>();
for (const file of sources(SRC).sort()) {
  const rel = path.relative(SRC, file).split(path.sep).join('/');
  for (const method of methodsOf(rel, readFileSync(file, 'utf8'))) {
    // A name declared twice in one file (an overload, a nested helper) reads as one method, as the inventory's does.
    const seen = METHODS.get(method.at);
    if (seen) {
      seen.writes.push(...method.writes.map((index) => index + seen.lines.length));
      seen.lines.push(...method.lines);
    } else METHODS.set(method.at, method);
  }
}
const WRITERS = [...METHODS.values()].filter((method) => method.writes.length > 0).map((method) => method.at).sort();

test('every method that changes what an account\'s Drive or its attachments hold is declared, and nothing else is', () => {
  const declared = Object.keys(DRIVE_USAGE_WRITERS).sort();
  assert.deepEqual(
    WRITERS.filter((at) => !declared.includes(at)),
    [],
    'a writer of Drive or attachment rows appeared with no entry in DRIVE_USAGE_WRITERS — call flagDriveUsage after ' +
      'its commit and declare who flags it, or declare it exempt with the reason it moves no byte',
  );
  assert.deepEqual(
    declared.filter((at) => !WRITERS.includes(at)),
    [],
    'a DRIVE_USAGE_WRITERS entry no longer writes anything the stored usage counts — remove it',
  );
});

test('every declared writer is flagged by a method that calls flagDriveUsage after its commit, or says why not', () => {
  const unflagged: string[] = [];
  for (const [at, declared] of Object.entries(DRIVE_USAGE_WRITERS)) {
    if ('exempt' in declared) {
      assert.ok(declared.exempt.trim().length > 0, `${at} is exempt with no reason`);
      continue;
    }
    assert.ok(declared.flaggedBy.length > 0, `${at} names no method that flags it`);
    for (const by of declared.flaggedBy) {
      const method = METHODS.get(by);
      if (!method) {
        unflagged.push(`${at}: ${by} does not exist`);
        continue;
      }
      // After the transaction that commits (its loggedRetry or transientWriteRetry, which closes the
      // withTransactionRetry call), or for a method with no transaction after its last write: never inside the
      // closure, where a retry would flag before the commit and a rollback would leave a flag for nothing.
      const last = Math.max(
        ...method.lines.map((line, index) => (/(?:loggedRetry|transientWriteRetry)\(/.test(line) ? index : -1)),
        ...method.writes,
      );
      const flag = method.lines.findIndex((line, index) => index > last && /\bflagDriveUsage\(/.test(line));
      if (flag < 0) unflagged.push(`${at}: ${by} calls flagDriveUsage( nowhere after its commit`);
    }
  }
  assert.deepEqual(unflagged, [], 'a Drive usage writer is declared flagged by a method that does not flag it after its commit');
});

test('the retention sweep\'s staging DELETE returns the owners it flags', () => {
  const method = METHODS.get('files/file-retention-sweep.ts#removeIdleStagings');
  assert.ok(method, 'files/file-retention-sweep.ts#removeIdleStagings is gone');
  assert.match(method.lines.join('\n'), /DELETE FROM drive_staging[\s\S]*?RETURNING owner_id/);
});
