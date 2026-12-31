import Markdown from 'react-markdown';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { MarkdownLink, transcriptUrlTransform } from '../components/Transcript';
import { ReferenceLink, referenceUrlTransform, rehypeReferenceGaps } from './markdownLinks';

const TASK = '34TqaiSUMbQfgTGgyTuNK';

function classesOf(markdown: string): string {
  const html = renderToStaticMarkup(
    <MemoryRouter>
      <Markdown rehypePlugins={[rehypeReferenceGaps]} urlTransform={referenceUrlTransform} components={{ a: ReferenceLink }}>
        {markdown}
      </Markdown>
    </MemoryRouter>,
  );
  return /<a class="([^"]*)"/.exec(html)?.[1] ?? '';
}

describe('rehypeReferenceGaps', () => {
  it('gives a reference room where it touches a word on either side', () => {
    expect(classesOf(`修复已经合入了[存储驱动](orbit-task:${TASK})仍然显示`)).toBe('md-reference has-gap-before has-gap-after');
  });

  it('adds none beside punctuation or a space, which already set it off', () => {
    expect(classesOf(`修复已经合入，[存储驱动](orbit-task:${TASK})。`)).toBe('md-reference');
    expect(classesOf(`Merged; [Storage driver](orbit-task:${TASK}) still runs.`)).toBe('md-reference');
  });

  it('reads the word inside a neighbouring element', () => {
    expect(classesOf(`**合入**[存储驱动](orbit-task:${TASK})`)).toBe('md-reference has-gap-before');
  });

  it('leaves an ordinary link alone', () => {
    expect(classesOf('看[这里](https://example.com)吧')).toBe('');
  });

  it('wraps the name apart from the icon, so hover can underline the name alone', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <Markdown rehypePlugins={[rehypeReferenceGaps]} urlTransform={referenceUrlTransform} components={{ a: ReferenceLink }}>
          {`[存储驱动](orbit-task:${TASK})`}
        </Markdown>
      </MemoryRouter>,
    );
    expect(html).toContain('<span class="md-reference-name">存储驱动</span>');
  });

  it('gives an inline file the same room, on a wrapper around its chip', () => {
    const render = (markdown: string): string =>
      renderToStaticMarkup(
        <MemoryRouter>
          <Markdown rehypePlugins={[rehypeReferenceGaps]} urlTransform={transcriptUrlTransform} components={{ a: MarkdownLink }}>
            {markdown}
          </Markdown>
        </MemoryRouter>,
      );
    expect(render('改了[LoginPage.tsx](src/pages/LoginPage.tsx)里的跳转')).toContain('<span class="md-link-gap has-gap-before has-gap-after">');
    expect(render('改了 [LoginPage.tsx](src/pages/LoginPage.tsx)。')).not.toContain('md-link-gap');
  });

  it('gives a reference in a conversation the same room', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <Markdown rehypePlugins={[rehypeReferenceGaps]} urlTransform={transcriptUrlTransform} components={{ a: MarkdownLink }}>
          {`启动[存储驱动](orbit-task:${TASK})和其他`}
        </Markdown>
      </MemoryRouter>,
    );
    expect(html).toContain('class="md-reference has-gap-before has-gap-after"');
  });
});
