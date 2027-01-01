import type { AccountSandboxView, SandboxPreviewView, SandboxView } from '@orbit/shared';
import previewPayloads from '../src/test/sandboxPreviewPayloads.json';

const baseSandbox = previewPayloads.sessionList[0] as unknown as SandboxView;
const basePreview = baseSandbox.previews![0] as SandboxPreviewView;
const sessionId = previewPayloads.sessionId;
const accountItem = previewPayloads.accountPage.items[0] as unknown as AccountSandboxView;

const sandbox = (over: Partial<SandboxView>, preview: Partial<SandboxPreviewView>): SandboxView => ({
  ...baseSandbox,
  state: 'RUNNING',
  stopReason: null,
  runsForSessionId: sessionId,
  ...over,
  previews: [{ ...basePreview, ...preview }],
});

export const STRIP_SCENES = {
  'runner-asleep': sandbox(
    { state: 'STOPPED', stopReason: 'IDLE' },
    { state: 'STOPPED', command: 'npx vite --port 3000', runnerSleeping: true },
  ),
  'connecting-files': sandbox({ state: 'RUNNING' }, { state: 'STARTING', filesStep: 'CONNECTING_FILES' }),
  live: sandbox({ state: 'RUNNING' }, { state: 'LIVE', filesStep: undefined }),
  'failure-try-again': sandbox(
    { state: 'RUNNING' },
    { state: 'FAILED', filesReason: 'RUNNER_NO_ANSWER', failure: null },
  ),
  'session-just-ended': sandbox({ state: 'RUNNING', sessionEnded: true }, { state: 'STOPPED', command: 'npx vite --port 3000' }),
} as const satisfies Record<string, SandboxView>;

export const SETTINGS_SCENE: AccountSandboxView[] = [{
  ...accountItem,
  previews: [{
    ...accountItem.previews![0],
    state: 'FAILED',
    filesReason: 'RUNNER_NO_ANSWER',
    failure: null,
  }],
}];

export const SESSION_ID = sessionId;