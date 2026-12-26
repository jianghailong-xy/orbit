import { t as englishT, type createTranslator } from '@orbit/shared';
import { ApiError } from '../api';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/** A file the diff drawer can draw: the formats every browser decodes. The extension is all there is
 *  before the bytes are read, and it decides whether they are read at all — anything else (an
 *  archive, a font, a PDF, HEIC that only Safari draws) is offered as a download instead. */
export function isDrawableImage(path: string): boolean {
  return /\.(?:png|jpe?g|gif|webp|avif|bmp|ico)$/i.test(path);
}

/** A changed file the diff drawer draws: a picture by its extension, binary to git, and still in the
 *  worktree (a deleted one has nothing to read). */
export function isDrawnPicture(file: { path: string; additions: number; deletions: number; status?: string | null }): boolean {
  return (
    (file.additions < 0 || file.deletions < 0) &&
    !(file.status || '').toUpperCase().startsWith('D') &&
    isDrawableImage(file.path)
  );
}

/** Why a worktree file can't be shown, and whether reading it again can help. */
export interface WorktreeFileFailure {
  title: string;
  detail: string;
  canRetry: boolean;
}

// The native clients' words (OrbitKit WorktreeFileFailure, Android's twin), so one file reads the same
// on every client.
export const fileDeleted = (t: TranslateFn = englishT): WorktreeFileFailure => ({
  title: t('projects.worktreeFileDeleted'),
  detail: t('projects.worktreeFileDeletedDetail'),
  canRetry: false,
});

export const imageUnreadable = (t: TranslateFn = englishT): WorktreeFileFailure => ({
  title: t('projects.worktreeFileImageUnreadable'),
  detail: t('projects.worktreeFileImageUnreadableDetail'),
  canRetry: true,
});

/** A failed read of GET /sessions/:id/worktree-file, by the status the server answered. */
export function worktreeFileFailure(error: unknown, t: TranslateFn = englishT): WorktreeFileFailure {
  switch (error instanceof ApiError ? error.status : 0) {
    case 404:
      return {
        title: t('projects.worktreeFileNotFound'),
        detail: t('projects.worktreeFileNotFoundDetail'),
        canRetry: true,
      };
    case 413:
      return {
        title: t('projects.worktreeFileTooLarge'),
        detail: t('projects.worktreeFileTooLargeDetail'),
        canRetry: false,
      };
    case 503:
      return {
        title: t('projects.worktreeFileRunnerUnavailable'),
        detail: t('projects.worktreeFileRunnerUnavailableDetail'),
        canRetry: true,
      };
    case 504:
      return {
        title: t('projects.worktreeFileTimedOut'),
        detail: t('projects.worktreeFileTimedOutDetail'),
        canRetry: true,
      };
    case 400:
    case 403:
      return { title: t('projects.worktreeFileUnavailable'), detail: (error as ApiError).message, canRetry: false };
    default:
      return {
        title: t('projects.worktreeFileCouldntLoad'),
        detail: error instanceof Error && error.message ? error.message : t('projects.worktreeFileCouldntLoadDetail'),
        canRetry: true,
      };
  }
}

/** "412 KB", "3.4 MB": a file's size as the preview's head states it. */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}
