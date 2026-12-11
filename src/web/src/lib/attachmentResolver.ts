import { createContext } from 'react';
import { fetchAttachmentFolder, fetchAttachmentObjectUrl, type AttachmentFolder } from '../api';

/**
 * How a surface fetches an attachment's bytes (as an object URL). Defaults to the bearer-guarded
 * owner route; the public shared pages override it with the share-token route so a logged-out
 * viewer can still see inline images (see SharedSessionPage).
 *
 * Its own module rather than the transcript's: the coordinator question card draws the pictures a
 * question attaches, and the card is imported by the transcript's own rows (an answered question is
 * drawn where its turn was), so the card must not import the transcript back.
 */
/** The signed-in owner's attachment resolver; surfaces without a custom provider use this. */
export const defaultAttachmentResolver = (id: string): Promise<string> => fetchAttachmentObjectUrl(id);

export const AttachmentResolverContext =
  createContext<(id: string) => Promise<string>>(defaultAttachmentResolver);

// A folder's files never change once it is made, so each id is asked once a page load. A read that fails is forgotten,
// so the next link to it asks again.
const folderReads = new Map<string, Promise<AttachmentFolder | null>>();

function readFolderOnce(id: string): Promise<AttachmentFolder | null> {
  let read = folderReads.get(id);
  if (!read) {
    read = fetchAttachmentFolder(id);
    folderReads.set(id, read);
    read.catch(() => folderReads.delete(id));
  }
  return read;
}

/**
 * Whether a linked attachment is a folder bundle, and what is in it: a transcript draws a folder's pictures where the
 * link is. The owner's route by default; the public and guest pages set null, since the route is the owner's alone, and
 * their links stay chips.
 */
export const AttachmentFolderContext = createContext<((id: string) => Promise<AttachmentFolder | null>) | null>(readFolderOnce);
