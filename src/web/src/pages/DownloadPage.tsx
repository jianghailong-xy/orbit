import {
  AndroidOutlined,
  AppleOutlined,
  CheckOutlined,
  CopyOutlined,
  DesktopOutlined,
  DownloadOutlined,
  MobileOutlined,
} from '@ant-design/icons';
import {
  ANDROID_MIN_OS,
  IOS_APP_STORE_URL,
  IOS_MIN_OS,
  MACOS_MIN_OS,
  type LatestClientsResponse,
} from '@orbit/shared';
import { useEffect, useMemo, useState, type ReactElement } from 'react';
import { Link } from 'react-router-dom';
import { getToken } from '../api';
import { Button, LinkButton } from '../components/ui/Button';
import { servesPublicHome } from '../lib/publicHome';
import { encodeQr, qrSvgPath } from '../lib/qrCode';
import { detectVisitorPlatform, type VisitorPlatform } from '../lib/visitorPlatform';
import { OrbitAppIcon } from './LoginPage';
import './DownloadPage.css';

export { detectVisitorPlatform, type VisitorPlatform };

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

export function formatReleaseDate(iso: string): string | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function QrCode({ value, label }: { value: string; label: string }) {
  const { viewBox, d } = useMemo(() => {
    const qr = encodeQr(value);
    const margin = 4;
    const total = qr.size + margin * 2;
    return { viewBox: `0 0 ${total} ${total}`, d: qrSvgPath(qr, margin) };
  }, [value]);
  return (
    <svg className="download-qr-svg" viewBox={viewBox} role="img" aria-label={label} shapeRendering="crispEdges">
      <rect width="100%" height="100%" fill="#ffffff" />
      <path d={d} fill="#1f2329" />
    </svg>
  );
}

const DEFAULT_CLIENTS: LatestClientsResponse = {
  source: 'fallback',
  ios: { appStoreUrl: IOS_APP_STORE_URL, minOs: IOS_MIN_OS },
  stable: null,
};

/**
 * Public client download page (`/download`): works signed out or signed in, outside the auth gate.
 * All Mac and Android binaries download directly from `dl.orbitd.io` (stable channel by default),
 * and iPhone/iPad links to the Apple App Store.
 */
export function DownloadPage() {
  const [data, setData] = useState<LatestClientsResponse>(DEFAULT_CLIENTS);
  const [loaded, setLoaded] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const visitor = useMemo(
    () =>
      detectVisitorPlatform(
        typeof navigator !== 'undefined' ? navigator.userAgent : '',
        typeof navigator !== 'undefined' ? navigator.maxTouchPoints ?? 0 : 0,
      ),
    [],
  );

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const showHostedLinks = servesPublicHome();
  const showSelfHostedNote = Boolean(origin && !showHostedLinks);
  const authed = Boolean(getToken());

  useEffect(() => {
    const prev = document.title;
    document.title = 'Download Orbit';
    return () => {
      document.title = prev;
    };
  }, []);

  useEffect(() => {
    let live = true;
    fetch('/api/clients/latest', { headers: { accept: 'application/json' } })
      .then((res) => (res.ok ? (res.json() as Promise<LatestClientsResponse>) : null))
      .then((payload) => {
        if (live && payload && payload.ios?.appStoreUrl) {
          setData(payload);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (live) setLoaded(true);
      });
    return () => {
      live = false;
    };
  }, []);

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => {
        setCopiedKey((current) => (current === key ? null : current));
      }, 2000);
    } catch {
      // Clipboard unavailable (e.g. insecure non-localhost HTTP) — silently ignore.
    }
  };

  const stable = data.stable;
  const macos = stable?.macos ?? null;
  const android = stable?.android ?? null;
  const releaseDate = stable?.publishedAt ? formatReleaseDate(stable.publishedAt) : null;

  const platformOrder: Array<'macos' | 'ios' | 'android'> =
    visitor === 'ios'
      ? ['ios', 'android', 'macos']
      : visitor === 'android'
        ? ['android', 'ios', 'macos']
        : ['macos', 'ios', 'android'];

  const cards: Record<'macos' | 'ios' | 'android', ReactElement> = {
    macos: (
      <section
        key="macos"
        className={`download-card${visitor === 'macos' ? ' download-card--featured' : ''}`}
        aria-labelledby="download-card-macos"
      >
        <div>
          <div className="download-card-head">
            <span className="download-plat-icon" aria-hidden="true">
              <DesktopOutlined />
            </span>
            {visitor === 'macos' && <span className="download-device-pill">This device</span>}
          </div>
          <h2 id="download-card-macos">Orbit for Mac</h2>
          <p className="download-card-req">
            Apple Silicon (M1 or later) · {macos?.minOs ?? MACOS_MIN_OS}
          </p>
          <p className="download-card-desc">
            Signed and notarized disk image. Checks for stable updates automatically after install.
          </p>
        </div>
        <div>
          {macos ? (
            <>
              <LinkButton
                href={macos.url}
                variant={visitor === 'macos' ? 'primary' : 'default'}
                size="large"
                className="download-cta"
                icon={<DownloadOutlined />}
              >
                Download for Mac
              </LinkButton>
              <div className="download-file-meta">
                <code>{macos.filename}</code>
                {macos.sizeBytes ? ` · ${formatBytes(macos.sizeBytes)}` : ''}
              </div>
            </>
          ) : (
            <>
              <Button disabled size="large" className="download-cta" icon={<DownloadOutlined />}>
                {loaded ? 'Coming soon' : 'Loading…'}
              </Button>
              <div className="download-file-meta">Stable disk image hosted on dl.orbitd.io</div>
            </>
          )}
          <div className="download-card-foot">
            {macos?.sha256 && (
              <>
                <button
                  type="button"
                  className="download-sha-btn"
                  onClick={() => void copyText('macos-sha', macos.sha256!)}
                >
                  {copiedKey === 'macos-sha' ? 'SHA-256 copied' : 'Copy SHA-256'}
                </button>
                {' · '}
              </>
            )}
            Client window only. To run agents on this Mac, add it in <strong>Settings → Machines</strong>.
          </div>
        </div>
      </section>
    ),

    ios: (
      <section
        key="ios"
        className={`download-card${visitor === 'ios' ? ' download-card--featured' : ''}`}
        aria-labelledby="download-card-ios"
      >
        <div>
          <div className="download-card-head">
            <span className="download-plat-icon" aria-hidden="true">
              <MobileOutlined />
            </span>
            {visitor === 'ios' && <span className="download-device-pill">This device</span>}
          </div>
          <h2 id="download-card-ios">Orbit for iPhone &amp; iPad</h2>
          <p className="download-card-req">App Store · {data.ios.minOs}</p>
          {visitor !== 'ios' && (
            <div className="download-qr">
              <QrCode value={data.ios.appStoreUrl} label="QR code for Orbit on the Apple App Store" />
              <div className="download-qr-copy">
                <strong>Scan on iPhone or iPad</strong>
                Opens Orbit directly in the Apple App Store.
              </div>
            </div>
          )}
        </div>
        <div>
          <LinkButton
            href={data.ios.appStoreUrl}
            target="_blank"
            rel="noopener noreferrer"
            variant={visitor === 'ios' ? 'primary' : 'default'}
            size="large"
            className="download-cta"
            icon={<AppleOutlined />}
          >
            Download on App Store
          </LinkButton>
          <div className="download-file-meta">Free · Updates via App Store</div>
          <div className="download-card-foot">
            Works on iPhone and iPad with push notifications and universal links.
          </div>
        </div>
      </section>
    ),

    android: (
      <section
        key="android"
        className={`download-card${visitor === 'android' ? ' download-card--featured' : ''}`}
        aria-labelledby="download-card-android"
      >
        <div>
          <div className="download-card-head">
            <span className="download-plat-icon" aria-hidden="true">
              <AndroidOutlined />
            </span>
            {visitor === 'android' && <span className="download-device-pill">This device</span>}
          </div>
          <h2 id="download-card-android">Orbit for Android</h2>
          <p className="download-card-req">{android?.minOs ?? ANDROID_MIN_OS} · Signed APK</p>
          {visitor !== 'android' && android && (
            <div className="download-qr">
              <QrCode value={android.url} label="QR code to download Orbit for Android" />
              <div className="download-qr-copy">
                <strong>Scan on your phone</strong>
                Downloads the v{android.version} APK directly from dl.orbitd.io.
              </div>
            </div>
          )}
          {!android && (
            <p className="download-card-desc">
              Signed Android package hosted directly on dl.orbitd.io. Future stable updates arrive inside the app.
            </p>
          )}
        </div>
        <div>
          {android ? (
            <>
              <LinkButton
                href={android.url}
                variant={visitor === 'android' ? 'primary' : 'default'}
                size="large"
                className="download-cta"
                icon={<DownloadOutlined />}
              >
                Download APK
              </LinkButton>
              <div className="download-file-meta">
                <code>{android.filename}</code>
                {android.sizeBytes ? ` · ${formatBytes(android.sizeBytes)}` : ''}
              </div>
            </>
          ) : (
            <>
              <Button disabled size="large" className="download-cta" icon={<DownloadOutlined />}>
                {loaded ? 'Coming soon' : 'Loading…'}
              </Button>
              <div className="download-file-meta">Stable APK hosted on dl.orbitd.io</div>
            </>
          )}
          <div className="download-card-foot">
            {android?.sha256 && (
              <>
                <button
                  type="button"
                  className="download-sha-btn"
                  onClick={() => void copyText('android-sha', android.sha256!)}
                >
                  {copiedKey === 'android-sha' ? 'SHA-256 copied' : 'Copy SHA-256'}
                </button>
                {' · '}
              </>
            )}
            Allow installing once; future stable updates arrive inside the app.
          </div>
        </div>
      </section>
    ),
  };

  return (
    <div className="download-page">
      <header className="download-bar">
        <div className="download-wrap">
          <nav className="download-nav" aria-label="Orbit">
            <Link className="download-nav-brand" to="/">
              <OrbitAppIcon />
              Orbit
            </Link>
            <div className="download-nav-links">
              <Link to="/download" aria-current="page">
                Download
              </Link>
              <Link to="/help">Docs</Link>
              {showHostedLinks && <Link to="/#pricing">Pricing</Link>}
            </div>
            <div className="download-nav-right">
              {authed ? (
                <Link className="download-pill download-pill--solid" to="/">
                  Open Orbit
                </Link>
              ) : (
                <>
                  <Link className="download-pill" to="/login">
                    Sign in
                  </Link>
                  <Link className="download-pill download-pill--solid" to="/login">
                    Get started
                  </Link>
                </>
              )}
            </div>
          </nav>
        </div>
      </header>

      <main className="download-shell">
        <section className="download-hero">
          <h1>Download Orbit</h1>
          <p className="download-hero-sub">
            Native apps for Mac, iPhone, iPad, and Android. Follow projects, sessions, and approvals from any device.
          </p>
          {stable && (
            <div className="download-release-pill">
              <span className="download-release-dot" aria-hidden="true" />
              <span>
                <strong>Stable · v{stable.version}</strong>
                {releaseDate ? ` · Released ${releaseDate}` : ''}
              </span>
            </div>
          )}
        </section>

        <div className="download-grid">{platformOrder.map((key) => cards[key])}</div>

        {showSelfHostedNote && (
          <aside className="download-selfhost" aria-label="Self-hosted server address">
            <span>
              <strong>Signing in to this server?</strong> Native apps default to <code>orbitd.io</code>. Set your server
              address on the sign-in screen:
            </span>
            <span className="download-origin-chip">
              <code>{origin}</code>
              <Button
                size="small"
                icon={copiedKey === 'origin' ? <CheckOutlined /> : <CopyOutlined />}
                onClick={() => void copyText('origin', origin)}
              >
                {copiedKey === 'origin' ? 'Copied' : 'Copy'}
              </Button>
            </span>
          </aside>
        )}
      </main>

      <div className="download-wrap">
        <footer className="download-footer">
          <span>Orbit is open source under the MIT licence.</span>
          <nav aria-label="More">
            <Link to="/download" aria-current="page">
              Download
            </Link>
            <Link to="/help">Docs</Link>
            {showHostedLinks && <Link to="/#pricing">Pricing</Link>}
            {showHostedLinks && <Link to="/privacy">Privacy</Link>}
          </nav>
        </footer>
      </div>
    </div>
  );
}
