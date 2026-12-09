import { describe, expect, it } from 'vitest';
import { returnsToComposer } from './queuedTurnRestore';

const BG_WAKE = [
  '<background-job-wake>',
  '  A background job you started with bg_run has news you were waiting for; the control plane opened this turn for it:',
  '    bgj_10bca948d369｜job｜npm test｜land gate',
  '      ended｜completed｜exit code 0',
  '  The control plane recorded this for you; the user did not say it.',
  '</background-job-wake>',
].join('\n');

describe('returnsToComposer', () => {
  it('hands back a message somebody typed', () => {
    expect(returnsToComposer({ content: 'and then deploy' })).toBe(true);
  });

  it('keeps back a turn the control plane says it wrote, whatever it says', () => {
    expect(returnsToComposer({ content: 'npm test -w @orbit/web', authoredByOrbit: true })).toBe(false);
    expect(returnsToComposer({ content: '请开始执行任务「Fix the race」。', authoredByOrbit: true })).toBe(false);
  });

  it('keeps back another session’s message: somebody typed it, but not the reader', () => {
    const card = { fromSessionId: '01a0cca7-8609-70ed-a0e2-d4b55b832b60', fromTitle: 'Worker', fromAgentName: 'orbit' };
    expect(returnsToComposer({ content: 'please review the migration', sessionMessage: card })).toBe(false);
    // The same words with no card beside them are a message the reader typed, and come back.
    expect(returnsToComposer({ content: 'please review the migration' })).toBe(true);
  });

  it('keeps back the wakes and deliveries by their shape, from a server that does not say so', () => {
    expect(returnsToComposer({ content: BG_WAKE })).toBe(false);
    expect(returnsToComposer({ content: 'Checks failed on the combined tree', openItemDelivery: { itemId: 'i' } })).toBe(false);
    expect(returnsToComposer({ content: 'From Orbit · project started', projectStarted: { projectId: 'p' } })).toBe(false);
    // The turn telling the session one of its owner requests ended: its card says where it stands, not the tray.
    const ended = [
      'Orbit owner request 01a23c05-4fde-748c-b0bd-17daf864eccb (MANUAL_STEP) ended DONE: the owner did what was asked.',
      '',
      'This turn was queued by Orbit when the request ended, not typed by a person. The request is final and will not wake this session again.',
      '',
      '```json',
      '{}',
      '```',
    ].join('\n');
    expect(returnsToComposer({ content: ended })).toBe(false);
  });
});
