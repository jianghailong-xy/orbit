import { readFileSync, globSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ERROR_ARTICLE } from './drawerArticles';

const root = resolve(import.meta.dirname, '../../../../../docs/help');
const articles = globSync('*/*.md', { cwd: root }).map((path) => {
  const front = readFileSync(resolve(root, path), 'utf8').split('---')[1];
  const list = front.match(/^errors: \[(.*)\]$/m)?.[1];
  return { path, errors: list ? list.split(', ') : [] };
});

describe('failure cards and English help articles', () => {
  it('covers every declared error', () => {
    expect(new Set(articles.flatMap((a) => a.errors))).toEqual(new Set(Object.keys(ERROR_ARTICLE)));
  });

  it.each(Object.entries(ERROR_ARTICLE))('%s opens the member article %s declaring it', (error, slug) => {
    const article = articles.find((a) => a.path.endsWith(`/${slug}.md`));
    expect(article?.errors).toContain(error);
    expect(article?.path).not.toMatch(/^admin-and-self-hosting\//);
  });
});
