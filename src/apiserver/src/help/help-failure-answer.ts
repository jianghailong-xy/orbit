import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { ERROR_ARTICLE, GUIDE_OBJECT_KINDS, parseRunFailureKind, type GuideFailure } from '@orbit/shared';
import type { HelpLibrary } from './help-library';

export function isFailureOrigin(value: Prisma.JsonValue): boolean {
  return !!value && typeof value === 'object' && !Array.isArray(value) && value.surface === 'failure-card';
}

export function readGuideFailure(value: unknown): GuideFailure {
  const { objectKind, objectId, failureKind } = (value ?? {}) as GuideFailure;
  if (!GUIDE_OBJECT_KINDS.includes(objectKind) ||
      !(objectKind === 'enrollment' && objectId === null || typeof objectId === 'string' && /^[a-zA-Z0-9_./-]{1,160}$/.test(objectId))) {
    throw new BadRequestException('Choose a failure card to explain.');
  }
  return { objectKind, objectId, failureKind: typeof failureKind === 'string' && Object.hasOwn(ERROR_ARTICLE, failureKind)
    ? failureKind : parseRunFailureKind(failureKind) };
}

/** Read the paragraph marked for this cause in the member article. */
export function fixedFailureAnswer(library: HelpLibrary, kind: GuideFailure['failureKind'], retryAt: Date | null = null): string {
  if (!kind) return 'Orbit could not classify this failure. You can ask a follow-up or choose Still stuck.';
  const slug = Object.hasOwn(ERROR_ARTICLE, kind)
    ? ERROR_ARTICLE[kind as keyof typeof ERROR_ARTICLE]
    : 'sessions-that-pause-and-resume';
  const article = library.article(slug, false);
  const paragraph = article?.body.split(`<!-- why: ${kind} -->`)[1]?.trimStart().split(/\n\s*\n/)[0];
  if (!article || !paragraph) throw new Error(`Missing help paragraph for ${kind}`);
  const retry = retryAt ? ` Orbit scheduled a retry for ${retryAt.toISOString()}.` : '';
  return `${paragraph} [1]${retry}\n\nNo model was used.\n\nSources:\n[1] [${article.title}](orbit:/help/${article.category}/${article.slug})`;
}
