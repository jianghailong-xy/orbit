import {
  AndroidOutlined,
  AppleOutlined,
  CheckOutlined,
  CopyOutlined,
  DesktopOutlined,
  DownloadOutlined,
  ExportOutlined,
  LeftOutlined,
  MobileOutlined,
} from '@ant-design/icons';
import {
  ANDROID_MIN_OS,
  GITHUB_RELEASES_URL,
  IOS_APP_STORE_URL,
  IOS_MIN_OS,
  MACOS_MIN_OS,
  type LatestClientsResponse,
} from '@orbit/shared';
import { useEffect, useMemo, useState, type ReactElement } from 'react';
import { Link } from 'react-router-dom';
import { getToken } from '../api';
import { Button, LinkButton } from '../components/ui/Button';
import { encodeQr, qrSvgPath } from '../lib/qrCode';
import { settingsReturnPath } from '../lib/settingsReturn';
import { OrbitAppIcon } from './LoginPage';
import './DownloadPage.css';

export type VisitorPlatform = 'macos' | 'ios' | 'android' | 'other';

/** Best-effort platform detection for highlighting the card that matches this device. */
export function detectVisitorPlatform(userAgent: string, maxTouchPoints = 0): VisitorPlatform {
  if (/Android/i.test(userAgent)) return 'android';
  if (/iPhone|iPad|iPod/i.test(userAgent)) return 'ios';
  // iPadOS Safari reports a Macintosh user agent with touch points.
  if (/Macintosh/i.test(userAgent) && maxTouchPoints > 1) return 'ios';
  if (/Macintosh|Mac OS X/i.test(userAgent)) return 'macos';
  return 'other';
}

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
  releasesUrl: GITHUB_RELEASES_URL,
};

/**
 * Public client download page (`/download`): works signed out or signed in, outside the auth gate.
 * Shows the latest stable release from `GET /api/clients/latest` (backed by `dl.orbitd.io/clients.json`),
 * and degrades cleanly to the App Store + GitHub Releases when the manifest is unavailable.
 */
export function DownloadPage() {
  const signedIn = !!getToken();
  const [data, setData] = useState<LatestClientsResponse>(DEFAULT_CLIENTS);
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
  const hostname = typeof window !== 'undefined' ? window.location.hostname : '';
  const showSelfHostedNote = Boolean(origin && hostname && hostname !== 'orbitd.io');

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
      .catch(() => {});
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
  const androidQrTarget = android?.url ?? (origin ? `${origin}/download` : data.releasesUrl);
  const backPath = signedIn ? settingsReturnPath() : '/login';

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
                <code>{macos.filename}</code> · {formatBytes(macos.sizeBytes)}
              </div>
            </>
          ) : (
            <>
              <LinkButton
                href={data.releasesUrl}
                target="_blank"
                rel="noopener noreferrer"
                variant={visitor === 'macos' ? 'primary' : 'default'}
                size="large"
                className="download-cta"
                icon={<ExportOutlined />}
              >
                Download on GitHub
              </LinkButton>
              <div className="download-file-meta">Stable disk image on GitHub Releases</div>
            </>
          )}
          <div className="download-card-foot">
            {macos && (
              <>
                <button
                  type="button"
                  className="download-sha-btn"
                  onClick={() => void copyText('macos-sha', macos.sha256)}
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
          {visitor !== 'android' && (
            <div className="download-qr">
              <QrCode value={androidQrTarget} label="QR code to download Orbit for Android" />
              <div className="download-qr-copy">
                <strong>Scan on your phone</strong>
                {android
                  ? `Downloads the v${android.version} APK directly.`
                  : 'Opens this page on your phone to install the APK.'}
              </div>
            </div>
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
                <code>{android.filename}</code> · {formatBytes(android.sizeBytes)}
              </div>
            </>
          ) : (
            <>
              <LinkButton
                href={data.releasesUrl}
                target="_blank"
                rel="noopener noreferrer"
                variant={visitor === 'android' ? 'primary' : 'default'}
                size="large"
                className="download-cta"
                icon={<ExportOutlined />}
              >
                Download on GitHub
              </LinkButton>
              <div className="download-file-meta">Signed APK on GitHub Releases</div>
            </>
          )}
          <div className="download-card-foot">
            {android && (
              <>
                <button
                  type="button"
                  className="download-sha-btn"
                  onClick={() => void copyText('android-sha', android.sha256)}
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
    <main className="download-page">
      <div className="download-shell">
        <header className="download-topbar">
          <Link className="download-brand" to={signedIn ? '/' : '/login'}>
            <OrbitAppIcon />
            <span>Orbit</span>
          </Link>
          <Link className="download-back" to={backPath}>
            <LeftOutlined />
            <span>{signedIn ? 'Back to Orbit' : 'Sign in'}</span>
          </Link>
        </header>

        <section className="download-hero">
          <OrbitAppIcon />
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

        <footer className="download-footer">
          {stable && (
            <>
              <a href={stable.releaseNotesUrl} target="_blank" rel="noopener noreferrer">
                Release notes (v{stable.version})
              </a>
              <span aria-hidden="true">·</span>
            </>
          )}
          <a href={data.releasesUrl} target="_blank" rel="noopener noreferrer">
            Beta builds &amp; older versions on GitHub
          </a>
          <span aria-hidden="true">·</span>
          <Link to="/help">Help center</Link>
          <span aria-hidden="true">·</span>
          <Link to="/privacy">Privacy</Link>
        </footer>
      </div>
    </main>
  );
}
