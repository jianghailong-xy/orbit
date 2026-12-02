import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DRIVE_CHAT_ENGINES,
  DRIVE_CHAT_UPLOADS_ROOT,
  DRIVE_CHAT_WORK_DIR,
  driveChatEngineSupported,
  driveChatGuidance,
  driveChatUploadsDir,
} from './driveChat';

/** The tools that change the drive, and the kinds of change a Drive chat makes (board ③: one group, one Undo). */
const CHANGING_TOOLS = ['drive_move', 'drive_put', 'drive_delete'];
const CHANGES = ['a new folder', 'a move', 'a rename', 'a move to Trash', 'new content for a file'];
const SESSION = '0193d2a4-7b1c-7e55-9a1b-3c4d5e6f7a8b';
const UPLOADS = `/home/orbit/.orbit/uploads/${SESSION}`;

/** The plan's Appendix A, the system-workspace branch as the owner agreed it: its ten numbered lines, unwrapped. */
function appendixA(): string[] {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const plan = readFileSync(path.join(here, '../../../docs/drive-chat-runs-on-cloud.md'), 'utf8');
  const appendix = plan.slice(plan.indexOf('## Appendix A'));
  const lines: string[] = [];
  for (const raw of appendix.split('\n')) {
    const item = /^(\d+)\. (.*)$/u.exec(raw);
    if (item) lines.push(item[2]);
    else if (lines.length > 0 && /^ {3,}\S/u.test(raw)) lines[lines.length - 1] += ` ${raw.trim()}`;
  }
  return lines;
}

describe('driveChatGuidance', () => {
  it('in the Drive-chat workspace is the plan\'s Appendix A verbatim, with {uploadsDir} the session\'s own', () => {
    const expected = appendixA().map((line) => line.replaceAll('{uploadsDir}', UPLOADS));
    expect(expected).toHaveLength(10);
    const lines = driveChatGuidance({ kind: 'DRIVE', uploadsDir: driveChatUploadsDir(SESSION) });
    expect(lines).toEqual(expected);
    expect(lines[2]).toContain(`Your scratch directory is ${UPLOADS}: cd there for any work that writes files.`);
    expect(lines.join('\n')).not.toContain('{uploadsDir}');
    // Another session's text names its own directory.
    const other = driveChatGuidance({ kind: 'DRIVE', uploadsDir: driveChatUploadsDir('0193d2a4-0000-7000-8000-000000000001') });
    expect(other[2]).toContain('/home/orbit/.orbit/uploads/0193d2a4-0000-7000-8000-000000000001:');
    expect(other.filter((line, i) => line !== lines[i])).toHaveLength(1);
  });

  it('on another Orbit Cloud workspace reads ~/Drive (not the stale ~/Files) and changes the drive through the drive_* tools only', () => {
    const lines = driveChatGuidance({ kind: 'CLOUD' });
    const cloud = lines.find((line) => line.includes('~/Drive'));
    expect(cloud).toBeDefined();
    expect(cloud).toMatch(/the drive is mounted at ~\/Drive, so read it there with ordinary file commands/);
    expect(cloud).toMatch(/Make every change to the drive with the drive_\* tools, never with file commands on ~\/Drive/);
    for (const change of CHANGES) expect(cloud).toContain(change);
    for (const tool of CHANGING_TOOLS) expect(cloud).toContain(tool);
    expect(lines.join('\n')).not.toMatch(/work on it there with ordinary file commands/);
  });

  it('off Orbit Cloud is the text it was, and no branch says ~/Files', () => {
    expect(driveChatGuidance({ kind: 'LOCAL' })).toEqual([
      "You are in a Drive chat: the owner talks to you from their Orbit Drive to find, sort, rename, move and trash files, and to ask what files say.",
      "The owner's words in this chat are their authorisation: when they ask for it, move, rename, make new folders and move items to Trash without asking again.",
      'Never overwrite a file with a same-named one. When a move, a rename or a new file would take a name that is already used, stop and ask the owner instead: name both files (path, size, when each was last changed) and say which you recommend, keeping both under different names included.',
      'Trash is invisible to you: you cannot list, read or restore what is in it. The owner restores from Trash in Drive.',
      'Do not make share links: sharing is the owner\'s, in Drive.',
      'This session\'s machine does not mount the drive: work on it with the drive_* tools (drive_list, drive_get, drive_put, drive_move, drive_delete).',
      'Each of the owner\'s messages may come with the folder they have open and the items they selected: read those as what "here" and "these" mean.',
    ]);
    for (const where of [{ kind: 'DRIVE', uploadsDir: UPLOADS }, { kind: 'CLOUD' }, { kind: 'LOCAL' }] as const) {
      const lines = driveChatGuidance(where);
      expect(lines.join('\n')).not.toContain('~/Files');
      expect(lines.some((line) => line.startsWith('Never overwrite a file with a same-named one.'))).toBe(true);
    }
    // The two older branches differ only in the one line that says where the drive is.
    const cloud = driveChatGuidance({ kind: 'CLOUD' });
    const local = driveChatGuidance({ kind: 'LOCAL' });
    expect(cloud.length).toBe(local.length);
    expect(cloud.filter((line, i) => line !== local[i])).toHaveLength(1);
  });
});

describe('the Drive-chat workspace', () => {
  it('works in the mounted drive, its scratch in the session\'s uploads directory, on Claude Code only', () => {
    expect(DRIVE_CHAT_WORK_DIR).toBe('/home/orbit/Drive');
    expect(DRIVE_CHAT_UPLOADS_ROOT).toBe('/home/orbit/.orbit/uploads');
    expect(driveChatUploadsDir(SESSION.toUpperCase())).toBe(UPLOADS);
    expect(DRIVE_CHAT_ENGINES).toEqual(['claude']);
    expect(driveChatEngineSupported('claude')).toBe(true);
    for (const engine of ['codex', 'kimi', 'opencode', 'antigravity', 'cursor', 'dsh', '', null, undefined]) {
      expect(driveChatEngineSupported(engine)).toBe(false);
    }
  });
});
