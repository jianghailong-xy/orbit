import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FreeModelCtx, type FreeModelHelp, Transcript } from './Transcript';

const help: FreeModelHelp = { onTry: () => {} };
const render = (events: unknown[], context: FreeModelHelp | null = help) =>
  renderToStaticMarkup(
    <FreeModelCtx.Provider value={context}>
      <Transcript events={events as never} />
    </FreeModelCtx.Provider>,
  );

const failed = (model: string, seq = 2, message = 'Unexpected server error. Check server logs for details.') => ({
  seq,
  type: 'error',
  payload: { message, code: 'FREE_MODEL_UNAVAILABLE', model },
});
const asked = (seq: number) => ({ seq, type: 'user', payload: { text: 'hello' } });
const LINE = 'The free model is unavailable right now.';
const offers = (html: string) => [...html.matchAll(/>Try (?:<!-- -->)?([^<]+)</g)].map((match) => match[1]);

describe('a free model that failed', () => {
  it('is one line and an offer of the next model in the list, in place of OpenCode’s text', () => {
    const html = render([asked(1), failed('opencode/hy4-flash-free')]);
    expect(html).toContain(LINE);
    expect(offers(html)).toEqual(['MiMo V2.6 Flash']);
    expect(html).not.toContain('Unexpected server error');
    expect(html).not.toContain('chat-error');
  });

  it('offers the default for a free model the list no longer holds, and nothing after the last one', () => {
    expect(offers(render([asked(1), failed('opencode/beam-free')]))).toEqual(['DeepSeek V4.1 Flash']);
    const last = render([asked(1), failed('opencode/nemotron-3.5-super-vl-free')]);
    expect(last).toContain(LINE);
    expect(offers(last)).toEqual([]);
  });

  it('keeps the offer on the latest failure only, and drops it once the conversation goes on', () => {
    const twice = render([asked(1), failed('opencode/deepseek-v4.1-flash-free'), asked(3), failed('opencode/hy4-flash-free', 4)]);
    expect(twice.split(LINE)).toHaveLength(3);
    expect(offers(twice)).toEqual(['MiMo V2.6 Flash']);
    expect(offers(render([asked(1), failed('opencode/hy4-flash-free'), asked(3)]))).toEqual([]);
  });

  it('is the line alone where nothing can be sent', () => {
    const html = render([asked(1), failed('opencode/hy4-flash-free')], null);
    expect(html).toContain(LINE);
    expect(offers(html)).toEqual([]);
  });

  it('is the line for an old runner\'s beam-free failure, as the server stores it with the code (2026-12-03)', () => {
    // Orbit Cloud's runner (0.1.261-beta.136) sent OpenCode's words alone; the apiserver now marks them from the
    // session's model (src/apiserver/src/runner-api/free-model-unavailable.ts) and stores exactly this payload.
    const stored = {
      message: 'Unexpected server error. Check server logs for details.',
      code: 'FREE_MODEL_UNAVAILABLE',
      model: 'opencode/beam-free',
    };
    const html = render([asked(1), { seq: 2, type: 'error', payload: stored }]);
    expect(html).toContain(LINE);
    expect(offers(html)).toEqual(['DeepSeek V4.1 Flash']);
    expect(html).not.toContain('chat-error');
  });

  it('leaves an error without the code as the engine said it', () => {
    const html = render([asked(1), { seq: 2, type: 'error', payload: { message: 'Upstream request failed: Model is unavailable.' } }]);
    expect(html).toContain('Upstream request failed: Model is unavailable.');
    expect(html).not.toContain(LINE);
  });
});
