import type { Translator } from './localeState';

/**
 * The file as a copy held in memory, for an upload to send. Chrome can refuse to open a pasted file for the request
 * itself (net::ERR_ACCESS_DENIED) while the page can still read it, and a file on disk can change while it is sent.
 * A file the page cannot read either is refused here, in words the reader can act on.
 */
export async function inMemoryCopy(file: File, t: Translator['t']): Promise<File> {
  let bytes: ArrayBuffer;
  try {
    bytes = await file.arrayBuffer();
  } catch {
    throw new Error(t('sessions.composerUploadUnreadable'));
  }
  return new File([bytes], file.name, { type: file.type, lastModified: file.lastModified });
}

/** Why an upload failed, for the reader. A `TypeError` is fetch ending with no answer ("Failed to fetch"). */
export function uploadFailureReason(error: unknown, t: Translator['t']): string {
  return error instanceof TypeError ? t('sessions.listCannotReach') : (error as Error).message;
}
