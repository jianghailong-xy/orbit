import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { RunEvent } from '../api';
import { Transcript } from './Transcript';

const draw = (payload: RunEvent['payload']) =>
  renderToStaticMarkup(<Transcript events={[{ seq: 1, type: 'user', turnId: 't1', payload }]} />);

describe('a Feishu reply to one of the session’s messages', () => {
  it('quotes the message at the top of the bubble, as plain text, and not the note the agent read', () => {
    const note = '\n\n<orbit-replied-to>\nThis was sent in Feishu as a reply.\n> **41 GB** free.\n</orbit-replied-to>';
    const html = draw({ text: `Why?${note}`, controlPlaneNote: note, repliedTo: '**41 GB** free.' });
    expect(html).toContain('Replying to');
    expect(html).toContain('>41 GB free.</span>');
    expect(html).not.toContain('sent in Feishu');
    expect(html.indexOf('41 GB free.')).toBeLessThan(html.indexOf('Why?'));
  });

  it('draws nothing over a message that carries no quote', () => {
    for (const payload of [{ text: 'Why?' }, { text: 'Why?', repliedTo: ' ' }, { text: 'Why?', repliedTo: { text: 'x' } }]) {
      expect(draw(payload)).not.toContain('chat-replied-to');
    }
  });
});
