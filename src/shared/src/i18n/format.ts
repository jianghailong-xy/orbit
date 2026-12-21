import type { UiLanguage } from './locales.js';

export type Message = readonly MessageNode[];
type MessageNode =
  | readonly ['text' | 'arg', string]
  | readonly ['plural', string, Readonly<Record<string, Message>>]
  | readonly ['tag', number, Message];

export type Segment =
  | { type: 'text'; text: string }
  | { type: 'tag'; index: number; children: Segment[] };

type Params = Readonly<Record<string, string | number>>;

function format(message: Message, params: Params, plural: Intl.PluralRules): Segment[] {
  return message.flatMap((node): Segment[] => {
    switch (node[0]) {
      case 'text': return [{ type: 'text', text: node[1] }];
      case 'arg': {
        const value = params[node[1]];
        if (value === undefined) throw new Error(`Missing message argument: ${node[1]}`);
        return [{ type: 'text', text: String(value) }];
      }
      case 'tag': return [{ type: 'tag', index: node[1], children: format(node[2], params, plural) }];
      case 'plural': {
        const count = params[node[1]];
        if (typeof count !== 'number' || !Number.isFinite(count)) throw new Error(`Invalid plural count: ${node[1]}`);
        const branch = node[2][`=${count}`] ?? node[2][plural.select(count)] ?? node[2].other;
        return format(branch, params, plural);
      }
    }
  });
}

function plainText(segments: Segment[]): string {
  return segments.map(segment => segment.type === 'text' ? segment.text : plainText(segment.children)).join('');
}

/** Render only text and indexed tag segments; values are always text, even when they contain markup. */
export function createTranslatorRuntime(locale: UiLanguage, messages: Readonly<Record<string, Message>>) {
  const plural = new Intl.PluralRules(locale);
  const segments = (key: string, params: Params = {}) => format(messages[key], params, plural);
  return {
    segments,
    t: (key: string, params?: Params) => plainText(segments(key, params)),
  };
}
