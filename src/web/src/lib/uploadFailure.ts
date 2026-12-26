import type { Translator } from './localeState';

/**
 * Why an upload failed, for the reader. A `TypeError` is fetch ending with no answer from the server, which a browser
 * words as "Failed to fetch" both when the connection broke and when it could not read the file (moved, deleted or
 * rewritten since it was picked), so the file is read again to tell the two apart. Any other error is the server's words.
 */
export async function uploadFailureReason(error: unknown, file: File, t: Translator['t']): Promise<string> {
  if (!(error instanceof TypeError)) return (error as Error).message;
  try {
    await file.slice(0, 1).arrayBuffer();
  } catch {
    return t('sessions.composerUploadUnreadable');
  }
  return t('sessions.listCannotReach');
}
