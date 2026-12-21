import { defineConfig } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import baseline from './playwright.config.mjs';

// The cold-open probe of pictures with stored sizes (transcript-image.browser.mjs), on the dev server: no build first.
export default defineConfig({
  ...baseline,
  testMatch: 'transcript-image*.browser.mjs',
  testIgnore: [],
  globalSetup: [],
  outputDir: '../.transcript-image-results',
  reporter: [['list'], ['json', { outputFile: fileURLToPath(new URL('../.transcript-image-results/report.json', import.meta.url)) }]],
  use: { ...baseline.use, baseURL: 'http://127.0.0.1:4179' },
  webServer: {
    ...baseline.webServer,
    command: 'npm run dev -- --host 127.0.0.1 --port 4179 --strictPort',
    url: 'http://127.0.0.1:4179',
  },
});
