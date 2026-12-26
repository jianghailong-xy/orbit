import { describe, expect, it } from 'vitest';
import { resolveHelpLanguage } from './helpLanguage';

describe('resolveHelpLanguage', () => {
  it('follows explicit Help picker -> resolved uiLanguage -> translationLanguage -> en', () => {
    // 1. Explicit Help picker wins over everything
    expect(resolveHelpLanguage({ stored: 'en', uiLanguage: 'zh-Hans', translationLanguage: 'zh-Hans' })).toBe('en');
    expect(resolveHelpLanguage({ stored: 'zh-Hans', uiLanguage: 'en', translationLanguage: 'en' })).toBe('zh-Hans');

    // 2. Resolved uiLanguage wins over translationLanguage when Help picker is unset or unsupported
    expect(resolveHelpLanguage({ stored: null, uiLanguage: 'zh-Hans', translationLanguage: 'en' })).toBe('zh-Hans');
    expect(resolveHelpLanguage({ stored: 'fr', uiLanguage: 'en', translationLanguage: 'zh-Hans' })).toBe('en');

    // 3. Falls back to translationLanguage when uiLanguage is unsupported
    expect(resolveHelpLanguage({ stored: null, uiLanguage: 'ja', translationLanguage: 'zh-Hans' })).toBe('zh-Hans');

    // 4. Falls back to 'en' when none are supported
    expect(resolveHelpLanguage({ stored: null, uiLanguage: 'ja', translationLanguage: 'fr' })).toBe('en');
    expect(resolveHelpLanguage({ stored: null, uiLanguage: undefined, translationLanguage: undefined })).toBe('en');
  });
});
