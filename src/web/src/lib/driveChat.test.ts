import { describe, expect, it } from 'vitest';
import { driveChatScope } from './driveChat';
import { WIKI_CHAT_NO_ATTACHMENTS, type WikiChatAttachments } from './wikiChat';

/** The quiet panel's grey line under the box (board docs/mocks/drive-chat/03-panel-redesign.html ② ④, owner Q3 A). */
describe('driveChatScope', () => {
  const at = (folderId: string | null, label: string, ids: string[] = []): WikiChatAttachments => ({
    ...WIKI_CHAT_NO_ATTACHMENTS,
    page: { kind: 'folder', folderId, label },
    files: ids.length ? { ids, names: ids } : null,
  });

  it('names the folder open, the top level as all of Drive', () => {
    expect(driveChatScope(at(null, 'Drive'))).toBe('In all of Drive');
    expect(driveChatScope(at('scans', 'Scans'))).toBe('In Scans');
  });

  it('counts the rows selected', () => {
    expect(driveChatScope(at('scans', 'Scans', ['a']))).toBe('In Scans · 1 file selected');
    expect(driveChatScope(at(null, 'Drive', ['a', 'b', 'c']))).toBe('In all of Drive · 3 files selected');
  });

  it('says nothing until the folder is read', () => {
    expect(driveChatScope(WIKI_CHAT_NO_ATTACHMENTS)).toBeNull();
  });
});
