import { afterEach, describe, expect, it, vi } from 'vitest';
import { modelStepDone, readModelStepChoice, saveModelStepChoice } from './firstRunModelStep';

function memoryStorage() {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
    clear: () => items.clear(),
  };
}

afterEach(() => vi.unstubAllGlobals());

describe('first run step 1: done by the free-model trial read', () => {
  it.each(['ENGINE_SIGNED_IN', 'MODEL_KEY', 'ACCOUNT_POOL'])('%s: the account has a model', reason => {
    expect(modelStepDone({ reason: reason as never })).toBe(true);
  });
  it.each([null, 'MANAGED_RUNNER', 'OPENCODE_NOT_INSTALLED', 'OPENCODE_INSTALLATION_ERROR', 'WORKSPACE_CREDENTIAL'])(
    '%s: not done', reason => {
      expect(modelStepDone({ reason: reason as never })).toBe(false);
    });
  it('not done before the read answers', () => expect(modelStepDone(undefined)).toBe(false));
});

describe('the step choice, kept in this browser only', () => {
  it('survives in this browser, per account, and not across a cleared state', () => {
    const storage = memoryStorage();
    vi.stubGlobal('localStorage', storage);
    expect(readModelStepChoice('u1')).toBeNull();
    saveModelStepChoice('u1', 'skipped');
    expect(readModelStepChoice('u1')).toBe('skipped');
    saveModelStepChoice('u1', 'free');
    expect(readModelStepChoice('u1')).toBe('free');
    expect(readModelStepChoice('u2')).toBeNull();
    expect(readModelStepChoice(undefined)).toBeNull();
    storage.clear();
    expect(readModelStepChoice('u1')).toBeNull();
  });
  it('ignores anything else stored under the key, and a storage that refuses', () => {
    const storage = memoryStorage();
    vi.stubGlobal('localStorage', storage);
    storage.setItem('orbit.firstRun.modelStep.u1', 'done');
    expect(readModelStepChoice('u1')).toBeNull();
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } });
    expect(() => saveModelStepChoice('u1', 'skipped')).not.toThrow();
    expect(readModelStepChoice('u1')).toBeNull();
  });
});
