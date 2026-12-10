#!/usr/bin/env node
// Build the single-file browser bundle of `beautiful-mermaid` that the Apple and Android apps
// carry for offline Wiki diagrams, stamping the installed version so parity tests can verify it
// against package-lock.json.
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from '../node_modules/vite/dist/node/index.js';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(path.join(repo, 'node_modules/beautiful-mermaid/package.json'), 'utf8'));
const version = pkg.version;
const license = path.join(repo, 'node_modules/beautiful-mermaid/LICENSE');

const scratch = path.join(tmpdir(), `beautiful-mermaid-bundle-${process.pid}`);
mkdirSync(scratch, { recursive: true });
const entry = path.join(scratch, 'entry.js');
writeFileSync(
  entry,
  `import { renderMermaidSVG } from ${JSON.stringify(path.join(repo, 'node_modules/beautiful-mermaid/dist/index.js'))};\n` +
    `globalThis.beautifulMermaid = { renderMermaidSVG, version: ${JSON.stringify(version)} };\n`,
);

try {
  await build({
    configFile: false,
    logLevel: 'warn',
    define: {
      'process.env.NODE_ENV': '"production"',
    },
    build: {
      outDir: scratch,
      emptyOutDir: false,
      minify: true,
      lib: {
        entry,
        formats: ['iife'],
        name: '__orbitBeautifulMermaid',
        fileName: () => 'beautiful-mermaid.min.js',
      },
    },
  });

  const bundlePath = path.join(scratch, 'beautiful-mermaid.min.js');
  const raw = readFileSync(bundlePath, 'utf8').trimEnd();
  // Keep a clear version marker and global assignment at the end for parity checks.
  const stamped = `${raw}\n/* beautiful-mermaid ${version} */\n`;
  writeFileSync(bundlePath, stamped);

  const targets = [
    {
      js: path.join(repo, 'src/macos/OrbitApp/Sources/OrbitApp/Resources/beautiful-mermaid.min.js'),
      lic: path.join(repo, 'src/macos/OrbitApp/Sources/OrbitApp/Resources/beautiful-mermaid-LICENSE.txt'),
    },
    {
      js: path.join(repo, 'src/android/app/src/main/assets/mermaid/beautiful-mermaid.min.js'),
      lic: path.join(repo, 'src/android/app/src/main/assets/mermaid/LICENSE'),
    },
  ];
  for (const target of targets) {
    mkdirSync(path.dirname(target.js), { recursive: true });
    copyFileSync(bundlePath, target.js);
    copyFileSync(license, target.lic);
  }
  console.log(`Built beautiful-mermaid ${version} (${(Buffer.byteLength(stamped) / 1024 / 1024).toFixed(2)} MB)`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
