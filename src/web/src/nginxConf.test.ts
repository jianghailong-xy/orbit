import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * What the web image's nginx says about a public share page (`/s/…`), read out of the file the
 * image copies in (src/web/Dockerfile: `COPY src/web/nginx.conf /etc/nginx/conf.d/default.conf`).
 *
 * The page's address is the capability that opens it: a search engine must not keep it
 * (X-Robots-Tag) and a site its reader clicks through to must not be handed it (Referrer-Policy).
 * Two nginx rules decide whether those headers actually reach the browser, and both are held here:
 * an `add_header` in a block drops the ones it would inherit, and headers belong to the block that
 * finally serves the response — which, after `try_files … /index.html`, is `location /`, not this
 * one (`nginx:alpine`, 2026-09-25: that spelling served /s/<token> with neither header).
 */

const conf = readFileSync(new URL('../nginx.conf', import.meta.url), 'utf8');

/** The directives of `location <prefix> { … }`, comments dropped and whitespace collapsed. */
function locationDirectives(prefix: string): string[] {
  const code = conf.replace(/#[^\n]*/g, '');
  const open = code.indexOf(`location ${prefix} {`);
  if (open < 0) throw new Error(`nginx.conf has no \`location ${prefix}\` block`);
  const start = code.indexOf('{', open) + 1;
  let depth = 1;
  let end = start;
  while (depth > 0 && end < code.length) {
    if (code[end] === '{') depth += 1;
    if (code[end] === '}') depth -= 1;
    end += 1;
  }
  return code
    .slice(start, end - 1)
    .split(/;(?=(?:[^"]*"[^"]*")*[^"]*$)/) // not at a `;` inside a quoted value
    .map((d) => d.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

describe('nginx: WeChat access logs and referrers', () => {
  it('uses the redacted format for the SPA and the API proxy', () => {
    const format = conf.match(/^log_format orbit_web ([^;]+);/m)?.[1];
    expect(format).toContain('"$logged_request"');
    expect(format).toContain('"$logged_referer"');
    expect(format).not.toMatch(/\$(?:request\b|request_uri|args|query_string|http_referer)/);
    expect(conf).toContain('access_log /var/log/nginx/access.log orbit_web;');
    for (const prefix of ['/', '/api/']) {
      expect(locationDirectives(prefix).some(d => d.startsWith('access_log '))).toBe(false);
    }
    expect(locationDirectives('/api/')).toContain('proxy_pass http://apiserver:3000');
  });

  it('applies the referrer policy to errors and keeps it through the SPA fallback', () => {
    expect(conf).toContain('add_header Referrer-Policy $response_referrer_policy always;');
    expect(locationDirectives('/')).toContain('add_header Referrer-Policy $shell_referrer_policy always');
  });
});

describe('nginx: a public share page', () => {
  const share = locationDirectives('/s/');

  it('is not to be indexed, and is not handed on in a Referer', () => {
    expect(share).toContain('add_header X-Robots-Tag "noindex, nofollow" always');
    expect(share).toContain('add_header Referrer-Policy "no-referrer" always');
  });

  it('still says what the SPA shell says about caching', () => {
    const cacheControl = (ds: string[]) => ds.filter((d) => d.startsWith('add_header Cache-Control '));
    expect(cacheControl(share)).toEqual(cacheControl(locationDirectives('/')));
    expect(cacheControl(share)).toEqual(['add_header Cache-Control "no-cache" always']);
  });

  it('is served the SPA shell from its own block, so its headers are the ones sent', () => {
    // A last argument that is a URI would redirect internally, into `location /` and its headers.
    expect(share.filter((d) => d.startsWith('try_files '))).toEqual(['try_files /index.html =404']);
    // Every other path still falls back to the shell.
    expect(locationDirectives('/')).toContain('try_files $uri $uri/ /index.html');
  });

  it('names its link in the shell\'s head for a chat app, and only there', () => {
    // index.html's SSI include of /api/shared/<token>/card: WeChat read only "Orbit" off the bare shell.
    // Through `location /share-card/`, whose every refusal is empty: through /api/ a 404 wrote its JSON
    // into the head instead of the stub (nginx:alpine, 2026-11-13).
    expect(share).toContain('ssi on');
    expect(share).toContain('ssi_silent_errors on');
    expect(locationDirectives('/')).not.toContain('ssi on');
    const shell = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
    expect(shell).toContain(
      '<!--# block name="bare_title" --><title>Orbit</title><!--# endblock -->' +
        '<!--# include virtual="/share-card/${share_token}/card" stub="bare_title" -->',
    );
    const card = locationDirectives('/share-card/');
    expect(card).toContain('internal');
    expect(card).toContain('proxy_pass http://apiserver:3000/api/shared/');
    expect(card).toContain('proxy_intercept_errors on');
    expect(card).toContain('error_page 400 403 404 429 500 502 503 504 = @no_share_card');
    expect(locationDirectives('@no_share_card')).toEqual(['return 204']);
    expect(conf).toMatch(/map \$request_uri \$share_token \{/);
  });
});

describe('nginx: hashed assets', () => {
  const assets = locationDirectives('/assets/');

  it('calls a file it has immutable, and says nothing of one it does not', () => {
    // `always` stamps the 404 too, and Chromium then keeps "no such chunk" for a year: past the
    // rollback or revert that brings that very file name back, and through every reload.
    expect(assets.filter((d) => d.startsWith('add_header '))).toEqual([
      'add_header Cache-Control "public, max-age=31536000, immutable"',
    ]);
  });

  it('answers a missing file with 404, never the SPA shell where the browser expects JavaScript', () => {
    expect(assets.filter((d) => d.startsWith('try_files '))).toEqual(['try_files $uri =404']);
  });
});

describe('nginx: the script a page waits for', () => {
  it('is kept for a day, so that no load waits on asking again, and says nothing of a file it does not have', () => {
    expect(locationDirectives('= /theme-boot.js')).toEqual(['add_header Cache-Control "public, max-age=86400"']);
  });
});

describe('nginx: the service worker', () => {
  it('is revalidated on every check, so a deploy\'s worker replaces the old one, and says nothing of a file it does not have', () => {
    expect(locationDirectives('= /sw.js')).toEqual(['add_header Cache-Control "no-cache"']);
  });
});

describe('nginx: the icons the shell links', () => {
  it.each(['/favicon.ico', '/favicon.svg', '/favicon-32.png', '/apple-touch-icon.png'])(
    '%s is kept for a day, so a tab does not revalidate it, with no header of the shell\'s',
    (name) => {
      // Not `no-cache` from `location /`, and not a year or `immutable`: the names carry no hash.
      expect(locationDirectives(`= ${name}`)).toEqual(['add_header Cache-Control "public, max-age=86400"']);
    },
  );
});

describe('nginx: runner downloads', () => {
  const dl = locationDirectives('/dl/');

  it('answers a missing file with 404, never the SPA shell a runner would read as a manifest', () => {
    // /dl/previous/version.json is absent until one release has replaced another (src/web/Dockerfile).
    expect(dl.filter((d) => d.startsWith('try_files '))).toEqual(['try_files $uri =404']);
  });

  it('is revalidated like the shell, so a cache never serves a release a deploy replaced', () => {
    expect(dl.filter((d) => d.startsWith('add_header '))).toEqual(['add_header Cache-Control "no-cache" always']);
  });
});

describe('nginx: the pages\' Content-Security-Policy', () => {
  const policyOf = (ds: string[]) => ds.filter((d) => d.startsWith('add_header Content-Security-Policy '));
  const pages = policyOf(locationDirectives('/'));

  /** One policy's directives, by name, read out of its `add_header` line. */
  const directivesOf = (line: string | undefined) =>
    new Map(
      (/^add_header Content-Security-Policy "(.*)" always$/.exec(line ?? '')?.[1] ?? '').split(';').map((d): [string, string[]] => {
        const [name, ...sources] = d.trim().split(/\s+/);
        return [name, sources];
      }),
    );
  const loads = directivesOf(pages[0]);

  it('is on every answer of every block that serves the shell, and says the same in each', () => {
    expect(pages).toHaveLength(1);
    expect(policyOf(locationDirectives('= /'))).toEqual(pages);
    expect(policyOf(locationDirectives('/s/'))).toEqual(pages);
  });

  it('runs this origin\'s script files and nothing else: no inline code, no evaluated strings', () => {
    expect(loads.get('script-src')).toEqual(["'self'"]);
    expect(loads.get('default-src')).toEqual(["'self'"]);
    // A narrower directive would take over from script-src for what it names.
    expect([...loads.keys()].filter((name) => name.startsWith('script-src-'))).toEqual([]);
  });

  it('is one policy: a second one naming script paths stopped every script on iOS Safari 27.2', () => {
    expect(conf.replace(/#[^\n]*/g, '')).not.toContain('*:*/');
  });

  it('closes what default-src leaves open to a script or a form', () => {
    expect(loads.get('object-src')).toEqual(["'none'"]);
    expect(loads.get('base-uri')).toEqual(["'none'"]);
    expect(loads.get('form-action')).toEqual(["'self'"]);
  });

  it('keeps the shell CSP out of the server and other locations', () => {
    // A server-level add_header would reach `location /api/`, which has none of its own, and put a
    // second policy on the files the apiserver answers with `Content-Security-Policy: sandbox`.
    const serverLevel = conf.replace(/#[^\n]*/g, '').replace(/location[^{]*\{[^}]*\}/g, '');
    expect(serverLevel).not.toContain('add_header Content-Security-Policy');
    for (const block of ['/api/', '/assets/', '= /theme-boot.js', '/dl/', '= /healthz']) {
      expect(policyOf(locationDirectives(block))).toEqual([]);
    }
  });
});

describe('nginx: the managed runner browser\'s viewer', () => {
  // docs/runner-browser-design.md §4: a WebSocket on /api/runners/:id/browser/vnc that lasts as long as the owner watches.
  const VIEWER = '~ ^/api/runners/[^/]+/browser/vnc$';
  const viewer = locationDirectives(VIEWER);
  const code = conf.replace(/#[^\n]*/g, '');

  it('is a regex location, so nginx chooses it over the `/api/` prefix that drops the Upgrade header', () => {
    const pattern = new RegExp(VIEWER.slice(2));
    expect(pattern.test('/api/runners/34z8OKBXxDRYsIZwzJ35E/browser/vnc')).toBe(true);
    expect(pattern.test('/api/runners/0190a0b0-0000-7000-8000-000000000001/browser/vnc')).toBe(true);
    expect(pattern.test('/api/runners/34z8OKBXxDRYsIZwzJ35E')).toBe(false);
    expect(pattern.test('/api/runners/a/b/browser/vnc')).toBe(false);
    expect(locationDirectives('/api/')).toContain("proxy_set_header Connection ''");
  });

  it('passes the upgrade on, and only when the request asks for one', () => {
    expect(viewer).toContain('proxy_http_version 1.1');
    expect(viewer).toContain('proxy_set_header Upgrade $http_upgrade');
    expect(viewer).toContain('proxy_set_header Connection $orbit_vnc_connection');
    const map = /map \$http_upgrade \$orbit_vnc_connection \{([^}]*)\}/.exec(code)?.[1].replace(/\s+/g, ' ').trim();
    expect(map).toBe("default upgrade; '' close;");
  });

  it('writes no access log: the owner\'s login rides in the query', () => {
    expect(viewer).toContain('access_log off');
    // Nothing at server or http level turns it back on for this location.
    expect(viewer.filter((d) => d.startsWith('access_log'))).toEqual(['access_log off']);
  });

  it('does not take a quiet screen for a dead stream: an hour each way, nothing buffered', () => {
    expect(viewer).toContain('proxy_read_timeout 3600s');
    expect(viewer).toContain('proxy_send_timeout 3600s');
    expect(viewer).toContain('proxy_buffering off');
  });

  it('goes to an upstream of its own that keeps no failure count, so a long stream never marks the apiserver down', () => {
    // max_fails=1 (the default) lets a failed peer back by one request per fail_timeout and forgives it only when that
    // request ends: minutes later for a stream, and every other viewer meanwhile gets 502 "no live upstreams".
    expect(viewer).toContain('proxy_pass http://orbit_browser_vnc');
    const upstream = /upstream orbit_browser_vnc \{([^}]*)\}/.exec(code)?.[1];
    const servers = (upstream ?? '').split(';').map((d) => d.replace(/\s+/g, ' ').trim()).filter((d) => d.startsWith('server '));
    expect(servers).toEqual(['server apiserver:3000 max_fails=0']);
  });

  it('forwards who asked, as `/api/` does, and adds no header of its own to the answer', () => {
    for (const header of ['Host $host', 'X-Real-IP $remote_addr', 'X-Forwarded-For $proxy_add_x_forwarded_for', 'X-Forwarded-Proto $scheme',
      'X-Orbit-Request-Host $http_host', 'X-Orbit-Request-Proto $http_x_forwarded_proto']) {
      expect(viewer).toContain(`proxy_set_header ${header}`);
      expect(locationDirectives('/api/')).toContain(`proxy_set_header ${header}`);
    }
    expect(viewer.filter((d) => d.startsWith('add_header'))).toEqual([]);
  });
});

/**
 * The files a link to this site opens the Orbit apps by (src/web/well-known/, copied in by the Dockerfile): served as
 * JSON, never as the SPA shell, and naming the apps the stores ship — the Team ID the release signs with, the
 * Android release certificate (the GitHub release's android-identity.json `certificateSha256`).
 */
describe('nginx: homepage prerender and crawl/AI discovery files', () => {
  const root = locationDirectives('= /');

  it('serves home.html at the root where the deployment put it there, and index.html otherwise', () => {
    expect(root).toContain('add_header Cache-Control "no-cache" always');
    expect(root).toContain('try_files /home.html /index.html =404');
    expect(locationDirectives('= /home.html')).toEqual(['return 301 /']);
  });

  // The image's own steps, on a scratch directory: what the Dockerfile leaves, then homepage.sh.
  it.each([
    [undefined, false],
    ['false', false],
    ['true', true],
  ])('with ORBIT_HOMEPAGE=%s, homepage on: %s', (setting, on) => {
    const dir = mkdtempSync(join(tmpdir(), 'orbit-homepage-'));
    try {
      const shell = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
      writeFileSync(join(dir, 'index.html'), shell);
      mkdirSync(join(dir, 'kept'));
      writeFileSync(join(dir, 'kept/home.html'), shell);
      writeFileSync(join(dir, 'kept/robots.txt'), 'User-agent: *\nAllow: /\n');
      const script = readFileSync(new URL('../homepage.sh', import.meta.url), 'utf8')
        .replace('/usr/share/nginx/html', dir)
        .replaceAll('/usr/share/orbit', join(dir, 'kept'));
      const env = { PATH: process.env.PATH, ...(setting ? { ORBIT_HOMEPAGE: setting } : {}) };
      // Twice: a restarted container runs it again over its own result.
      for (let i = 0; i < 2; i += 1) execFileSync('sh', ['-c', script], { env });
      expect(existsSync(join(dir, 'home.html'))).toBe(on);
      expect(existsSync(join(dir, 'robots.txt'))).toBe(on);
      const marked = (name: string) => readFileSync(join(dir, name), 'utf8').includes('<html lang="en" data-homepage="on">');
      expect(marked('index.html')).toBe(on);
      if (on) expect(marked('home.html')).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('is left out of the web root by the image, which runs homepage.sh as it starts', () => {
    const dockerfile = readFileSync(new URL('../Dockerfile', import.meta.url), 'utf8');
    expect(dockerfile).toContain('COPY src/web/homepage.sh /docker-entrypoint.d/40-homepage.sh');
    expect(dockerfile).toContain('mv /usr/share/nginx/html/home.html /usr/share/nginx/html/robots.txt /usr/share/orbit/');
  });

  it('serves robots.txt where the deployment put it there and robots-private.txt otherwise, sitemap.xml, llms.txt, and og-image.png without SPA fallback', () => {
    expect(conf).not.toContain('orbitd.io');
    const robots = locationDirectives('= /robots.txt');
    expect(robots).toContain('default_type "text/plain; charset=utf-8"');
    expect(robots).toContain('try_files /robots.txt /robots-private.txt =404');
    expect(locationDirectives('= /robots-private.txt')).toEqual(['return 404']);

    const sitemap = locationDirectives('= /sitemap.xml');
    expect(sitemap).toContain('default_type "application/xml; charset=utf-8"');
    expect(sitemap).toContain('try_files $uri =404');

    const llms = locationDirectives('= /llms.txt');
    expect(llms).toContain('default_type "text/markdown; charset=utf-8"');
    expect(llms).toContain('try_files $uri =404');

    const og = locationDirectives('= /og-image.png');
    expect(og).toContain('add_header Cache-Control "public, max-age=86400"');
    expect(og).toContain('try_files $uri =404');
  });
});

describe('nginx: the app link files', () => {
  const read = (name: string) => JSON.parse(readFileSync(new URL(`../well-known/${name}`, import.meta.url), 'utf8'));

  it('serves each as a file, a missing one a 404, and the extensionless one as JSON', () => {
    const apple = locationDirectives('= /.well-known/apple-app-site-association');
    expect(apple).toContain('default_type application/json');
    expect(apple).toContain('try_files $uri =404');
    expect(locationDirectives('= /.well-known/assetlinks.json')).toContain('try_files $uri =404');
    expect(readFileSync(new URL('../Dockerfile', import.meta.url), 'utf8'))
      .toContain('COPY src/web/well-known /usr/share/nginx/html/.well-known');
  });

  it('names the iOS app and the page paths it opens natively', () => {
    const [detail] = read('apple-app-site-association').applinks.details;
    expect(detail.appIDs).toEqual(['S27N9A88JC.io.orbitd.app']);
    const opened = detail.components.filter((c: { exclude?: boolean }) => !c.exclude).map((c: { '/': string }) => c['/']);
    expect(opened).toEqual(expect.arrayContaining(['/enroll', '/tasks/*', '/sessions/*', '/projects/*', '/lists/*', '/runners', '/runners/*']));
    // An excluded path has to come before the wider one it carves out of: the first match decides.
    const order = detail.components.map((c: { '/': string }) => c['/']);
    expect(order.indexOf('/runners/*/browser')).toBeLessThan(order.indexOf('/runners/*'));
    expect(order.indexOf('/settings/machines/new')).toBeLessThan(order.indexOf('/settings/machines/*'));
  });

  it('names the Android release app by its signing certificates: the GitHub APK and Google Play', () => {
    const [link] = read('assetlinks.json');
    expect(link.target.package_name).toBe('io.orbitd.android');
    // Google Play re-signs its installs with Play App Signing's key, so the two channels carry different certificates.
    expect(link.target.sha256_cert_fingerprints.map((f: string) => f.replace(/:/g, '').toLowerCase()))
      .toEqual(['1535cc478f09a4209585518569428c9a0f12bd14add7309fba3547609ca82310',
        '01dd5f791b473b7ad18de7472df430d01fd8f45b3b4e2dd6fd3b6dcd53192ecd']);
  });
});
