// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GITHUB_RELEASES_URL, IOS_APP_STORE_URL, type LatestClientsResponse } from '@orbit/shared';
import { App } from '../App';
import { BootGate } from '../components/BootGate';
import { ThemeProvider } from '../lib/theme';
import { detectVisitorPlatform, formatBytes } from './DownloadPage';

const MANIFEST_ANSWER: LatestClientsResponse = {
  source: 'manifest',
  ios: {
    appStoreUrl: IOS_APP_STORE_URL,
    minOs: 'iOS 17+',
  },
  stable: {
    version: '0.2.1',
    tag: 'v0.2.1',
    publishedAt: '2026-12-08T10:00:00Z',
    releaseNotesUrl: 'https://github.com/jianghailong-xy/orbit/releases/tag/v0.2.1',
    macos: {
      version: '0.2.1',
      tag: 'v0.2.1',
      url: 'https://dl.orbitd.io/macos/v0.2.1/Orbitd-v0.2.1-arm64.dmg',
      filename: 'Orbitd-v0.2.1-arm64.dmg',
      sizeBytes: 19_293_798,
      sha256: 'a'.repeat(64),
      arch: 'arm64',
      minOs: 'macOS 14+',
    },
    android: {
      version: '0.2.1',
      tag: 'v0.2.1',
      url: 'https://dl.orbitd.io/android/v0.2.1/orbit-android-0.2.1.apk',
      filename: 'orbit-android-0.2.1.apk',
      sizeBytes: 14_889_779,
      sha256: 'b'.repeat(64),
      minOs: 'Android 10+',
    },
  },
  releasesUrl: GITHUB_RELEASES_URL,
};

let container: HTMLDivElement;
let root: Root | null = null;
let clientsPayload: LatestClientsResponse | null = MANIFEST_ANSWER;
let requests: string[] = [];

function mountAt(path: string) {
  window.history.replaceState({}, '', path);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  root = createRoot(container);
  act(() => {
    root!.render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <BrowserRouter>
            <BootGate>
              <App />
            </BootGate>
          </BrowserRouter>
        </ThemeProvider>
      </QueryClientProvider>,
    );
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  clientsPayload = MANIFEST_ANSWER;
  requests = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      requests.push(url);
      if (url === '/api/clients/latest') {
        if (!clientsPayload) {
          return new Response('unavailable', { status: 503 });
        }
        return new Response(JSON.stringify(clientsPayload), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url === '/api/auth/setup-status') {
        return new Response(JSON.stringify({ needsSetup: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url === '/api/auth/methods') {
        return new Response(JSON.stringify({ password: true, google: false, googleSignup: false }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ statusCode: 404 }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
  container = document.createElement('div');
  document.body.appendChild(container);
});

afterEach(() => {
  if (root) {
    act(() => root!.unmount());
    root = null;
  }
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('DownloadPage helpers', () => {
  it('detects macOS, iOS (including iPadOS), Android, and other platforms', () => {
    expect(detectVisitorPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')).toBe('macos');
    expect(detectVisitorPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5)).toBe('ios');
    expect(detectVisitorPlatform('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)')).toBe('ios');
    expect(detectVisitorPlatform('Mozilla/5.0 (Linux; Android 14; Pixel 8)')).toBe('android');
    expect(detectVisitorPlatform('Mozilla/5.0 (X11; Linux x86_64)')).toBe('other');
  });

  it('formats artifact sizes cleanly', () => {
    expect(formatBytes(19_293_798)).toBe('18.4 MB');
    expect(formatBytes(14_889_779)).toBe('14.2 MB');
    expect(formatBytes(2048)).toBe('2 KB');
  });
});

describe('/download public route and entry points', () => {
  it('opens signed out without setup redirect and renders stable Mac, App Store iOS, and Android APK links', async () => {
    mountAt('/download');
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(window.location.pathname).toBe('/download');
    expect(requests).not.toContain('/api/auth/setup-status');
    expect(container.textContent).toContain('Download Orbit');
    expect(container.textContent).toContain('Stable · v0.2.1');
    expect(container.textContent).toContain('Orbitd-v0.2.1-arm64.dmg');
    expect(container.textContent).toContain('orbit-android-0.2.1.apk');

    const links = Array.from(container.querySelectorAll('a'));
    expect(links.some((a) => a.getAttribute('href') === 'https://dl.orbitd.io/macos/v0.2.1/Orbitd-v0.2.1-arm64.dmg')).toBe(true);
    expect(links.some((a) => a.getAttribute('href') === IOS_APP_STORE_URL)).toBe(true);
    expect(links.some((a) => a.getAttribute('href') === 'https://dl.orbitd.io/android/v0.2.1/orbit-android-0.2.1.apk')).toBe(true);
    expect(links.some((a) => a.getAttribute('href') === GITHUB_RELEASES_URL)).toBe(true);
    // Desktop shows both iOS App Store and Android APK QR codes.
    expect(container.querySelectorAll('.download-qr-svg').length).toBe(2);
    // Self-hosted callout is shown because jsdom runs on localhost, not orbitd.io.
    expect(container.textContent).toContain('Signing in to this server?');
  });

  it('falls back cleanly to App Store + GitHub Releases when manifest is unavailable', async () => {
    clientsPayload = null;
    mountAt('/download');
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.textContent).toContain('Download Orbit');
    expect(container.textContent).not.toContain('Stable · v');
    const links = Array.from(container.querySelectorAll('a'));
    expect(links.some((a) => a.getAttribute('href') === IOS_APP_STORE_URL)).toBe(true);
    expect(links.filter((a) => a.getAttribute('href') === GITHUB_RELEASES_URL).length).toBeGreaterThanOrEqual(2);
  });

  it('links to /download from the login page footer beside Privacy', async () => {
    mountAt('/login');
    await act(async () => {
      await Promise.resolve();
    });

    const footerLinks = Array.from(container.querySelectorAll('.login-footer a')).map((a) => ({
      text: a.textContent?.trim(),
      href: a.getAttribute('href'),
    }));
    expect(footerLinks).toEqual([
      { text: 'Download apps', href: '/download' },
      { text: 'Privacy', href: '/privacy' },
    ]);
  });
});
