import { describe, expect, it } from 'vitest';
import { askExchanges, parseAnswer, parseDraft, questionFor, suggestedQuestions } from './helpAsk';

describe('parseAnswer', () => {
  it('reads a source list written without a heading when it closes the answer', () => {
    const parsed = parseAnswer('It sleeps [1].\n\n[1] [A machine shows Offline](orbit:/help/machines-and-engines/a-machine-shows-offline)');
    expect(parsed.sources).toEqual([
      { n: 1, title: 'A machine shows Offline', path: '/help/machines-and-engines/a-machine-shows-offline', slug: 'a-machine-shows-offline' },
    ]);
    expect(parsed.body).toBe('It sleeps [1](cite:1).');
  });

  it('leaves a number no source names as it was, and has no sources when it cites none', () => {
    const parsed = parseAnswer("I don't know: the articles do not say [3].");
    expect(parsed.sources).toEqual([]);
    expect(parsed.body).toBe("I don't know: the articles do not say [3].");
  });

  it('collects each in-app link once as a button and keeps its words in the sentence', () => {
    const parsed = parseAnswer('Open [build-box](orbit:/settings/machines/r1), then [build-box](orbit:/settings/machines/r1) again. See https://x.test.');
    expect(parsed.buttons).toEqual([{ label: 'build-box', href: 'orbit:/settings/machines/r1' }]);
    expect(parsed.body).toBe('Open build-box, then build-box again. See https://x.test.');
  });

  it('a line of in-app links alone becomes the buttons, not text as well', () => {
    const parsed = parseAnswer('It sleeps.\n\n[Open build-box](orbit:/settings/machines/r1) · [Register a machine](orbit:/settings/machines/new)\n\nThat is all.');
    expect(parsed.buttons.map((b) => b.label)).toEqual(['Open build-box', 'Register a machine']);
    expect(parsed.body).toBe('It sleeps.\n\nThat is all.');
  });

  it('reads [1][2] as two citations', () => {
    const parsed = parseAnswer('Run orbit doctor [1][2].\n\nSources:\n[1] [A](orbit:/help/x/a)\n[2] [B](orbit:/help/x/b)');
    expect(parsed.body).toBe('Run orbit doctor [1](cite:1) [2](cite:2).');
  });

  it('takes a bold heading and a list item marker', () => {
    const parsed = parseAnswer('Yes [1].\n\n**Sources:**\n- [1] [Connect a model](orbit:/help/get-started/connect-a-model)');
    expect(parsed.sources.map((s) => s.slug)).toEqual(['connect-a-model']);
    expect(parsed.body).toBe('Yes [1](cite:1).');
  });

  it('parses localized Chinese sources headings', () => {
    const parsed = parseAnswer('机器已离线 [1]。\n\n参考来源：\n[1] [机器显示为离线](orbit:/help/machines-and-engines/machine-offline)');
    expect(parsed.sources).toEqual([
      { n: 1, title: '机器显示为离线', path: '/help/machines-and-engines/machine-offline', slug: 'machine-offline' },
    ]);
    expect(parsed.body).toBe('机器已离线 [1](cite:1)。');
  });
});

describe('a link to one of the person\'s questions', () => {
  it('is a button like any page of the app, and an article\'s link in the text is not', () => {
    const { body, sources, buttons } = parseAnswer('It is planned: [Merge spins](orbit:/help/questions/35Lab). See [Your questions](orbit:/help/questions) or [A](orbit:/help/x/a).');
    expect(buttons).toEqual([{ label: 'Merge spins', href: 'orbit:/help/questions/35Lab' }, { label: 'Your questions', href: 'orbit:/help/questions' }]);
    expect(body).toBe('It is planned: Merge spins. See Your questions or [A](orbit:/help/x/a).');
    expect(sources).toEqual([]);
  });
});

describe('parseDraft', () => {
  it('shows no half-written link, citation or source list at any point, and only ever adds words', () => {
    const answer = 'It is **offline** [1]. [Open build-box](orbit:/settings/machines/m1) and check.\n\nSources:\n[1] [A machine shows Offline](orbit:/help/machines-and-engines/machine-offline)';
    let before = '';
    for (let end = 1; end <= answer.length; end += 1) {
      const { body, sources, buttons } = parseDraft(answer.slice(0, end));
      expect(body.replaceAll('[1](cite:1)', '')).not.toMatch(/[[\]]|orbit:|Sources|machine-offline/u);
      expect([sources, buttons]).toEqual([[], []]);
      expect(body.startsWith(before.trimEnd()), `${before} → ${body}`).toBe(true);
      before = body;
    }
    expect(before).toBe('It is **offline** [1](cite:1). Open build-box and check.');
  });

  it('holds back a Chinese sources heading', () => {
    expect(parseDraft('机器离线。\n\n参考来').body).toBe('机器离线。');
  });
});

describe('askExchanges', () => {
  it('pairs each question with its answer, or with why there is none', () => {
    const at = '2026-11-26T00:00:00.000Z';
    const exchanges = askExchanges([
      { role: 'user', text: 'First?', at },
      { role: 'assistant', text: 'First answer', at, card: { kind: 'change-setting', actionId: 'a1' } },
      { role: 'user', text: 'Second?', at },
      { role: 'assistant', text: '', at, error: 'DeepSeek answered 503. Ask again in a moment.' },
      { role: 'user', text: 'Third?', at },
    ]);
    expect(exchanges).toEqual([
      { question: 'First?', images: [], index: 0, at, answer: 'First answer', error: null, card: { kind: 'change-setting', actionId: 'a1' } },
      { question: 'Second?', images: [], index: 2, at, answer: '', error: 'DeepSeek answered 503. Ask again in a moment.', card: null },
      { question: 'Third?', images: [], index: 4, at, answer: '', error: null, card: null },
    ]);
  });
});

describe('the suggestions', () => {
  it('asks about an error on the page first, then the page, then what anyone asks', () => {
    expect(questionFor({ title: 'Add a second machine' })).toBe('How do I add a second machine?');
    expect(questionFor({ title: 'A machine shows Offline' })).toBeNull();
    expect(suggestedQuestions({
      errors: ['engine.signed-out'], articles: [{ title: 'Connect a model', errors: ['engine.signed-out'] } as never], pageArticles: [], offlineMachine: null,
    })[0]).toBe('What does "Connect a model" mean?');
    expect(suggestedQuestions({ errors: [], articles: [], pageArticles: [], offlineMachine: null })).toHaveLength(3);
    expect(suggestedQuestions({
      errors: ['runner.offline'], articles: [{ title: 'A machine shows Offline', errors: ['runner.offline'] } as never],
      pageArticles: [{ title: 'A machine shows Offline' } as never, { title: 'Add a second machine' } as never], offlineMachine: 'build-box',
    })).toEqual(['Why is build-box offline?', 'How do I add a second machine?', 'Which engines can run on a Linux server?']);
  });
});
