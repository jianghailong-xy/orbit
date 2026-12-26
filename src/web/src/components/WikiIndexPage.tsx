import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { RightOutlined } from '@ant-design/icons';
import { WikiEmpty } from './WikiCards';
import { WikiContentsButton } from './WikiDirectory';
import { wikiArticleIndexQuery, wikiDocIndexQuery } from '../lib/queries';
import { wikiSpacePath } from '../lib/wiki';
import {
  WIKI_INDEX_LETTERS,
  wikiArticlePath,
  wikiIndexGroups,
  wikiIndexMeta,
  wikiIndexSummary,
} from '../lib/wikiArticles';
import { wikiDocsIndexGroups, wikiDocsIndexMeta, wikiDocsIndexPath, wikiDocsIndexSummary, type WikiDocsIndexItem } from '../lib/wikiDocs';
import { useLocale } from '../lib/locale';
import { currentTranslator } from '../lib/localeState';

/**
 * The A–Z index (criterion 10, mocks 15 ④⑤, 16 ②; by document since its second revision, mocks 27 ③④,
 * 28 ②, where it files every document and every section title no other document shares — owner's call
 * 2026-09-29 — a document's title in bold): every article by title, under its letter —
 * a Latin title by its first letter, a Chinese one by its first character's pinyin, anything else
 * under `#` — with a letter bar that jumps to a group and greys the letters nothing starts with.
 *
 * iOS files the same titles under the same letters (`WikiArticleLogic.indexGroups`, the system's
 * `mandarinToLatin`), and the two are held to one list of cases in the shared fixture.
 */
export function WikiIndexPage({ spaceId, spaceSlug }: { spaceId: string; spaceSlug: string }) {
  useLocale();
  const docIndex = useQuery(wikiDocIndexQuery(spaceId));
  // A space with a confirmed plan indexes its documents and their sections (mock 27 ③④); before one, its articles.
  if (docIndex.data?.plan) return <WikiDocsIndexPage items={docIndex.data.items} spaceSlug={spaceSlug} />;
  return <WikiArticlesIndex spaceId={spaceId} spaceSlug={spaceSlug} />;
}

function WikiArticlesIndex({ spaceId, spaceSlug }: { spaceId: string; spaceSlug: string }) {
  useLocale();
  const index = useQuery(wikiArticleIndexQuery(spaceId));
  const items = useMemo(() => index.data?.items ?? [], [index.data]);
  const groups = useMemo(() => wikiIndexGroups(items), [items]);
  const present = new Set(groups.map((group) => group.letter));

  return (
    <div className="wk-az-page">
      <div className="wk-art-crumbrow">
        <div className="wk-crumb">
          <Link to={wikiSpacePath(spaceSlug)}>{currentTranslator().t('wiki.title')}</Link>
          <RightOutlined className="ic" />
          <span>{currentTranslator().t('wiki.azIndex')}</span>
        </div>
        <WikiContentsButton />
      </div>
      <h1 className="t-title">{currentTranslator().t('wiki.azIndex')}</h1>
      <div className="t-meta">{wikiIndexSummary(items.length)}</div>
      <nav className="wk-az-bar" aria-label={currentTranslator().t('wiki.azIndex')}>
        {WIKI_INDEX_LETTERS.map((letter) =>
          present.has(letter) ? (
            <button
              type="button"
              key={letter}
              onClick={() => document.getElementById(`wk-az-${letter}`)?.scrollIntoView({ block: 'start' })}
            >
              {letter}
            </button>
          ) : (
            <span key={letter} className="off" aria-disabled="true">
              {letter}
            </span>
          ),
        )}
      </nav>
      {index.isSuccess && items.length === 0 && <WikiEmpty>{currentTranslator().t('wiki.noArticles')}</WikiEmpty>}
      {groups.map((group) => (
        <section className="wk-az-g" key={group.letter} id={`wk-az-${group.letter}`}>
          <h2>
            {group.letter} <small>{group.items.length}</small>
          </h2>
          <div className="wk-az-list">
            {group.items.map((item) => (
              <Link key={`${item.topic.slug}:${item.part}`} to={wikiArticlePath(spaceSlug, item.topic.slug, item.part)}>
                <span className={`t${item.part === 0 ? ' ov' : ''}`}>{item.title}</span>
                <span className="m">{wikiIndexMeta(item)}</span>
              </Link>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

/** The index by document (mock 27 ③④): documents in bold with their number and category, sections with where they are. */
function WikiDocsIndexPage({ items, spaceSlug }: { items: readonly WikiDocsIndexItem[]; spaceSlug: string }) {
  useLocale();
  const groups = useMemo(() => wikiDocsIndexGroups(items), [items]);
  const present = new Set(groups.map((group) => group.letter));
  return (
    <div className="wk-az-page wk-az-docs">
      <div className="wk-art-crumbrow">
        <div className="wk-crumb">
          <Link to={wikiSpacePath(spaceSlug)}>{currentTranslator().t('wiki.title')}</Link>
          <RightOutlined className="ic" />
          <span>{currentTranslator().t('wiki.azIndex')}</span>
        </div>
        <WikiContentsButton />
      </div>
      <h1 className="t-title">{currentTranslator().t('wiki.azIndex')}</h1>
      <div className="t-meta">{wikiDocsIndexSummary(items)}</div>
      <nav className="wk-az-bar" aria-label={currentTranslator().t('wiki.azIndex')}>
        {WIKI_INDEX_LETTERS.map((letter) =>
          present.has(letter) ? (
            <button type="button" key={letter} onClick={() => document.getElementById(`wk-az-${letter}`)?.scrollIntoView({ block: 'start' })}>
              {letter}
            </button>
          ) : (
            <span key={letter} className="off" aria-disabled="true">
              {letter}
            </span>
          ),
        )}
      </nav>
      {groups.map((group) => (
        <section className="wk-az-g" key={group.letter} id={`wk-az-${group.letter}`}>
          <h2>
            {group.letter} <small>{group.items.length}</small>
          </h2>
          <div className="wk-az-list">
            {group.items.map((item) => (
              <Link key={`${item.docSlug}:${item.sectionKey ?? ''}`} to={wikiDocsIndexPath(spaceSlug, item)}>
                <span className={`t${item.kind === 'doc' ? ' ov' : ''}`}>{item.title}</span>
                <span className="m">{wikiDocsIndexMeta(item)}</span>
              </Link>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
