import { afterEach, expect, it, vi } from 'vitest';
import { loadUiTranslator } from './uiLanguage';

// A tab opened before the last deploy: the chunk its build named is gone.
vi.mock('@orbit/shared/i18n/zh-Hans', () => {
  throw new TypeError('Failed to fetch dynamically imported module');
});

afterEach(() => vi.unstubAllGlobals());

it('reads the deployed catalog when its own chunk is gone, keeping English for messages that no longer fit', async () => {
  const fetched = vi.fn(async (_url: string) => Response.json({
    'settings.language': [['text', '语言']],
    // The newer build passes this one a param this tab does not know.
    'common.cancel': [['text', '取消'], ['arg', 'what']],
    // common.save is absent: the newer build dropped it.
  }));
  vi.stubGlobal('fetch', fetched);
  const { t } = await loadUiTranslator('zh-Hans');
  expect(fetched).toHaveBeenCalledWith('/i18n/zh-Hans.json');
  expect(t('settings.language')).toBe('语言');
  expect(t('common.cancel')).toBe('Cancel');
  expect(t('common.save')).toBe('Save');
});

it('still fails when neither copy can be read, as LocaleProvider expects', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })));
  await expect(loadUiTranslator('zh-Hans')).rejects.toThrow('404');
});
