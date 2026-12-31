import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { HelpArticleMeta, HelpAskMessage } from '@orbit/shared';
import { describe, expect, it } from 'vitest';
import { askExchanges, parseAnswer, parseDraft, questionFor, suggestedQuestions, type AskExchange, type ParsedAnswer } from './helpAsk';

/** The cases every client's parser is held to; OrbitKit's HelpAskLogicTests reads the same file. */
interface Cases {
  answers: Array<{ name: string; text: string } & ParsedAnswer>;
  drafts: Array<{ name: string; text: string; body: string }>;
  streamed: { text: string; body: string };
  exchanges: { messages: HelpAskMessage[]; exchanges: AskExchange[] };
  suggestions: Array<{ name: string; errors: string[]; articles: HelpArticleMeta[]; pageArticles: HelpArticleMeta[]; offlineMachine: string | null; questions: string[] }>;
}
const path = ['../shared/src', 'src/shared/src'].map((dir) => resolve(process.cwd(), dir, 'help-ask-answer.fixture.json')).find(existsSync);
if (!path) throw new Error(`help-ask-answer.fixture.json not found from ${process.cwd()}`);
const cases = JSON.parse(readFileSync(path, 'utf8')) as Cases;

describe('parseAnswer', () => {
  it.each(cases.answers)('$name', ({ text, body, sources, buttons }) => {
    expect(parseAnswer(text)).toEqual({ body, sources, buttons });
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
    const { text: answer, body: whole } = cases.streamed;
    let before = '';
    for (let end = 1; end <= answer.length; end += 1) {
      const { body, sources, buttons } = parseDraft(answer.slice(0, end));
      expect(body.replaceAll('[1](cite:1)', '')).not.toMatch(/[[\]]|orbit:|Sources|machine-offline/u);
      expect([sources, buttons]).toEqual([[], []]);
      expect(body.startsWith(before.trimEnd()), `${before} → ${body}`).toBe(true);
      before = body;
    }
    expect(before).toBe(whole);
  });

  it.each(cases.drafts)('$name', ({ text, body }) => {
    expect(parseDraft(text).body).toBe(body);
  });
});

describe('askExchanges', () => {
  it('pairs each question with its answer, or with why there is none', () => {
    expect(askExchanges(cases.exchanges.messages)).toEqual(cases.exchanges.exchanges);
  });
});

describe('the suggestions', () => {
  it('makes a question of a title that is an instruction, and of no other', () => {
    expect(questionFor({ title: 'Add a second machine' })).toBe('How do I add a second machine?');
    expect(questionFor({ title: 'A machine shows Offline' })).toBeNull();
  });

  it.each(cases.suggestions)('$name', ({ questions, ...input }) => {
    expect(suggestedQuestions(input)).toEqual(questions);
  });
});
