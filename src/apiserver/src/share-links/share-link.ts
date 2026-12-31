import { BadRequestException, NotFoundException } from '@nestjs/common';

/**
 * What a public link is, independent of how it is stored or served: its root kinds, its layers and
 * their defaults, its lifecycle states, the one answer a dead link gives, and what "Tool output
 * off" removes from a transcript. docs/share-links-design.md §1, §3 and §4 are the contract.
 */

export type ShareRootKind = 'SESSION' | 'TASK' | 'PROJECT' | 'WIKI' | 'DRIVE_FILE' | 'ASK';

/** Every kind, in the order the contract lists them. */
export const SHARE_ROOT_KINDS: readonly ShareRootKind[] = ['SESSION', 'TASK', 'PROJECT', 'WIKI', 'DRIVE_FILE', 'ASK'];

export type ShareLayer = 'taskPages' | 'commentsAndFiles' | 'conversations' | 'toolOutput' | 'footnotes';

export type ShareInclude = Partial<Record<ShareLayer, boolean>>;

/**
 * The layers each kind of link has, with the value a layer takes when the owner never chose one
 * (contract §1, §10). Overview is not here: it is always included and cannot be turned off — on a
 * wiki link that is the home and its written documents. Tool output defaults on everywhere; on a
 * task or a project link it only matters once Conversations is on. A wiki's Footnotes — the quotes
 * and code excerpts its sentences cite — default off, as Conversations do.
 */
export const LAYER_DEFAULTS: Readonly<Record<ShareRootKind, Readonly<ShareInclude>>> = {
  SESSION: { toolOutput: true },
  TASK: { commentsAndFiles: false, conversations: false, toolOutput: true },
  PROJECT: { taskPages: true, commentsAndFiles: false, conversations: false, toolOutput: true },
  WIKI: { footnotes: false },
  // One file has no layers: the link serves the version it was pinned to and nothing else.
  DRIVE_FILE: {},
  // A conversation with the assistant has none either: its questions and answers, and nothing else (public-ask.ts).
  ASK: {},
};

/** The kind's layers with what is stored laid over their defaults. A stored key the kind does not
 *  have, or one that is not a boolean, is not a choice anybody made through this API and is ignored. */
export function resolveInclude(kind: ShareRootKind, stored: unknown): Required<ShareInclude> {
  const choices = stored && typeof stored === 'object' ? (stored as Record<string, unknown>) : {};
  const resolved: ShareInclude = {};
  for (const [layer, fallback] of Object.entries(LAYER_DEFAULTS[kind]) as [ShareLayer, boolean][]) {
    const chosen = choices[layer];
    resolved[layer] = typeof chosen === 'boolean' ? chosen : fallback;
  }
  return resolved as Required<ShareInclude>;
}

/**
 * The choices to store once `patch` is applied to `stored`: only keys somebody chose, so a default
 * the contract later changes still reaches every link nobody touched. A layer the kind does not
 * have is refused rather than stored — a project's `taskPages` on a session link would otherwise
 * sit in the row claiming a choice the page can never honour.
 */
export function mergeInclude(
  kind: ShareRootKind,
  stored: unknown,
  patch: ShareInclude | undefined,
): ShareInclude {
  const layers = LAYER_DEFAULTS[kind];
  const next: ShareInclude = {};
  const current = stored && typeof stored === 'object' ? (stored as Record<string, unknown>) : {};
  for (const layer of Object.keys(layers) as ShareLayer[]) {
    if (typeof current[layer] === 'boolean') next[layer] = current[layer] as boolean;
  }
  for (const [layer, value] of Object.entries(patch ?? {}) as [string, unknown][]) {
    if (value === undefined) continue;
    if (!(layer in layers)) {
      throw new BadRequestException(`include.${layer} does not apply to a ${kind.toLowerCase()} link`);
    }
    next[layer as ShareLayer] = value as boolean;
  }
  return next;
}

export type ShareLinkState = 'ACTIVE' | 'PAUSED' | 'ENDED';
/** Why a link is not ACTIVE: ended by its owner or by its expiry, or paused by the trash. */
export type ShareLinkStateReason = 'TURNED_OFF' | 'EXPIRED' | 'IN_TRASH';

/**
 * Where a link stands. Ended wins over paused: a link that was turned off, or ran past its expiry,
 * stays ended whatever happens to its root, while one whose session is in the trash comes back
 * when the session is restored (contract §3). Expiry is lazy — a link can be past `expiresAt` with
 * no `revokedAt` yet, and reads exactly as one that was settled.
 */
export function linkState(
  link: { revokedAt: Date | null; revokedReason: string | null; expiresAt: Date | null },
  rootInTrash: boolean,
  now: Date,
): { state: ShareLinkState; reason: ShareLinkStateReason | null } {
  if (link.revokedAt) {
    return { state: 'ENDED', reason: link.revokedReason === 'EXPIRED' ? 'EXPIRED' : 'TURNED_OFF' };
  }
  if (link.expiresAt && link.expiresAt.getTime() <= now.getTime()) return { state: 'ENDED', reason: 'EXPIRED' };
  if (rootInTrash) return { state: 'PAUSED', reason: 'IN_TRASH' };
  return { state: 'ACTIVE', reason: null };
}

/**
 * The one answer a token that opens nothing gets, whatever the reason: never issued, turned off,
 * expired, or a session in the trash. One message on purpose — a visitor must not be able to tell
 * a paused link from a dead one, or a dead one from a guess (contract §3).
 */
export const LINK_NOT_FOUND = 'shared link not found';

export function linkNotFound(): NotFoundException {
  return new NotFoundException(LINK_NOT_FOUND);
}

/** What a link with Tool output off shows of an event: in @orbit/shared, so the web's tests run the same cut. */
export { withoutToolOutput } from '@orbit/shared';
