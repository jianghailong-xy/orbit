import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'vite';

/**
 * Generates `dist/home.html` and `dist/home-cny.html` from the Vite-built `dist/index.html` by statically rendering
 * `src/pages/HomePage.tsx` and injecting the homepage's SEO/GEO `<head>` tags and JSON-LD.
 *
 * `nginx.conf` selects the homepage by host on `GET /` where the deployment sets `ORBIT_HOMEPAGE=true`
 * (`homepage.sh`); otherwise, and on every other route, it serves `dist/index.html`. Signed-in visitors on that root get `data-boot="app"` from
 * `theme-boot.js` before first paint so the loading splash covers the prerendered homepage cleanly.
 */

const webRoot = fileURLToPath(new URL('..', import.meta.url));
const repoPkgPath = resolve(webRoot, '../../package.json');
const distIndexPath = resolve(webRoot, 'dist/index.html');
const ssrOutDir = resolve(webRoot, '.ssr-home-tmp');

const SSI_TITLE_LINE =
  '<!--# block name="bare_title" --><title>Orbit</title><!--# endblock --><!--# include virtual="/share-card/${share_token}/card" stub="bare_title" -->';

const HOME_BOOT_STYLE =
  "html:not([data-boot='app']) #boot{display:none}html[data-boot='app'] #root{visibility:hidden}";

async function main() {
  const appVersion = JSON.parse(readFileSync(repoPkgPath, 'utf8')).version;
  const indexHtml = readFileSync(distIndexPath, 'utf8');

  if (!indexHtml.includes(SSI_TITLE_LINE)) {
    throw new Error('dist/index.html does not contain the expected bare_title SSI block');
  }
  if (!indexHtml.includes('</style>')) {
    throw new Error('dist/index.html does not contain </style>');
  }
  if (!indexHtml.includes('<div id="root"></div>')) {
    throw new Error('dist/index.html does not contain <div id="root"></div>');
  }

  try {
    await build({
      root: webRoot,
      configFile: resolve(webRoot, 'vite.config.ts'),
      logLevel: 'silent',
      build: {
        ssr: resolve(webRoot, 'src/entry-home-ssr.tsx'),
        outDir: ssrOutDir,
        emptyOutDir: true,
        rollupOptions: {
          output: {
            entryFileNames: 'entry-home-ssr.mjs',
            format: 'es',
          },
        },
      },
      ssr: {
        noExternal: ['@ant-design/icons', '@orbit/shared'],
      },
    });

    const entryUrl = pathToFileURL(resolve(ssrOutDir, 'entry-home-ssr.mjs')).href;
    const { renderHomeDocument } = await import(entryUrl);
    for (const [currency, file] of [['USD', 'dist/home.html'], ['CNY', 'dist/home-cny.html']]) {
      const { headHtml, bodyHtml } = renderHomeDocument(appVersion, currency);

      if (!bodyHtml || !bodyHtml.includes('<h1') || !bodyHtml.includes('id="pricing"')) {
        throw new Error('Prerendered HomePage HTML is missing expected hero or pricing content');
      }

      let homeHtml = indexHtml
        .replace('<html lang="en">', currency === 'CNY' ? '<html lang="zh-Hans">' : '<html lang="en">')
        .replace(SSI_TITLE_LINE, headHtml)
        .replace('</style>', `${HOME_BOOT_STYLE}</style>`)
        .replace('<div id="boot">', '<div id="boot" aria-hidden="true">')
        .replace('<div id="root"></div>', `<div id="root">${bodyHtml}</div>`);

      // Strip the SSI explanatory comment that only applies to /s/<token>.
      homeHtml = homeHtml.replace(
        /\s*<!-- On a public link's page \(\/s\/<token>\)[\s\S]*?the title is Orbit\. -->\s*/,
        '\n    ',
      );

      if (!homeHtml.includes(HOME_BOOT_STYLE) || homeHtml.includes('<!--#')) {
        throw new Error(`Generated ${file} failed post-render invariant check`);
      }

      writeFileSync(resolve(webRoot, file), homeHtml, 'utf8');
      console.log(`Prerendered ${file} (${Buffer.byteLength(homeHtml, 'utf8')} bytes)`);
    }
  } finally {
    rmSync(ssrOutDir, { recursive: true, force: true });
  }
}

await main();
