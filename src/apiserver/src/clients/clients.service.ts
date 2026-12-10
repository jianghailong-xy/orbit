import { Injectable } from '@nestjs/common';
import {
  ANDROID_FEED_URL,
  ANDROID_MIN_OS,
  CLIENTS_MANIFEST_URL,
  IOS_APP_STORE_URL,
  IOS_MIN_OS,
  MACOS_APPCAST_URL,
  MACOS_MIN_OS,
  type ClientArtifact,
  type ClientChannelRelease,
  type LatestClientsResponse,
} from '@orbit/shared';

const CACHE_TTL_MS = 60_000;
const FETCH_TIMEOUT_MS = 3_000;
const ALLOWED_DL_HOST = 'dl.orbitd.io';

function isHttpsUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

function isOrbitDownloadUrl(value: unknown): value is string {
  if (!isHttpsUrl(value)) return false;
  try {
    return new URL(value).hostname === ALLOWED_DL_HOST;
  } catch {
    return false;
  }
}

function parseArtifact(raw: unknown): ClientArtifact | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (
    typeof r.version !== 'string' ||
    typeof r.tag !== 'string' ||
    !isOrbitDownloadUrl(r.url) ||
    typeof r.filename !== 'string'
  ) {
    return null;
  }
  const sizeBytes =
    typeof r.sizeBytes === 'number' && Number.isFinite(r.sizeBytes) && r.sizeBytes >= 0 ? r.sizeBytes : undefined;
  const sha256 = typeof r.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(r.sha256) ? r.sha256.toLowerCase() : undefined;
  return {
    version: r.version,
    tag: r.tag,
    url: r.url,
    filename: r.filename,
    ...(sizeBytes !== undefined ? { sizeBytes } : {}),
    ...(sha256 ? { sha256 } : {}),
    ...(typeof r.arch === 'string' ? { arch: r.arch } : {}),
    ...(typeof r.minOs === 'string' ? { minOs: r.minOs } : {}),
  };
}

function parseChannel(raw: unknown): ClientChannelRelease | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (
    typeof r.version !== 'string' ||
    typeof r.tag !== 'string' ||
    typeof r.publishedAt !== 'string'
  ) {
    return null;
  }
  return {
    version: r.version,
    tag: r.tag,
    publishedAt: r.publishedAt,
    macos: parseArtifact(r.macos),
    android: parseArtifact(r.android),
  };
}

/** Parses an untrusted `clients.json` payload into the safe stable-only public response. */
export function parseClientsManifest(raw: unknown): LatestClientsResponse | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (r.schemaVersion !== 1 || !r.channels || typeof r.channels !== 'object') return null;
  const iosRaw = r.ios && typeof r.ios === 'object' ? (r.ios as Record<string, unknown>) : null;
  const appStoreUrl = isHttpsUrl(iosRaw?.appStoreUrl) ? iosRaw.appStoreUrl : IOS_APP_STORE_URL;
  const minOs = typeof iosRaw?.minOs === 'string' && iosRaw.minOs.trim() ? iosRaw.minOs.trim() : IOS_MIN_OS;
  const channels = r.channels as Record<string, unknown>;
  const stable = parseChannel(channels.stable);
  return {
    source: 'manifest',
    ios: { appStoreUrl, minOs },
    stable,
  };
}

/** Extracts the newest stable macOS DMG entry from Sparkle's `dl.orbitd.io/appcast.xml`. */
export function parseStableMacosFromAppcast(
  xml: string,
): { version: string; tag: string; publishedAt: string; macos: ClientArtifact } | null {
  const itemRe = /<item>([\s\S]*?)<\/item>/g;
  for (const match of xml.matchAll(itemRe)) {
    const body = match[1];
    const channel = body.match(/<sparkle:channel>([^<]*)<\/sparkle:channel>/)?.[1]?.trim();
    if (channel && channel !== 'stable') continue;
    const version = body.match(/<sparkle:shortVersionString>([^<]*)<\/sparkle:shortVersionString>/)?.[1]?.trim();
    if (!version || version.includes('-')) continue;
    const enclosureUrl = body.match(/<enclosure[^>]*\burl="([^"]+)"/)?.[1]?.trim();
    if (!isOrbitDownloadUrl(enclosureUrl)) continue;
    const dmgUrl = enclosureUrl.replace(/\.zip$/i, '.dmg');
    if (!dmgUrl.endsWith('.dmg')) continue;
    const filename = dmgUrl.split('/').pop() ?? `Orbitd-v${version}-arm64.dmg`;
    const pubDateRaw = body.match(/<pubDate>([^<]*)<\/pubDate>/)?.[1]?.trim();
    const pubDate = pubDateRaw ? new Date(pubDateRaw) : null;
    const publishedAt = pubDate && !Number.isNaN(pubDate.getTime()) ? pubDate.toISOString() : '';
    const minSys = body.match(/<sparkle:minimumSystemVersion>([^<]*)<\/sparkle:minimumSystemVersion>/)?.[1]?.trim();
    const majorMin = minSys?.split('.')[0];
    const minOs = majorMin && /^\d+$/.test(majorMin) ? `macOS ${majorMin}+` : MACOS_MIN_OS;
    const tag = `v${version}`;
    return {
      version,
      tag,
      publishedAt,
      macos: {
        version,
        tag,
        url: dmgUrl,
        filename,
        arch: 'arm64',
        minOs,
      },
    };
  }
  return null;
}

/** Extracts the newest stable Android APK entry from `dl.orbitd.io/android/feed.json`. */
export function parseStableAndroidFromFeed(
  raw: unknown,
): { version: string; tag: string; publishedAt: string; android: ClientArtifact } | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (r.schemaVersion !== 1 || !Array.isArray(r.releases)) return null;
  for (const entry of r.releases) {
    if (!entry || typeof entry !== 'object') continue;
    const e = entry as Record<string, unknown>;
    const version = typeof e.versionName === 'string' ? e.versionName : '';
    const tag = typeof e.tag === 'string' ? e.tag : '';
    if (!version || version.includes('-') || e.prerelease === true) continue;
    if (!isOrbitDownloadUrl(e.apkUrl) || typeof e.apkName !== 'string') continue;
    const sizeBytes = typeof e.apkSize === 'number' && Number.isFinite(e.apkSize) && e.apkSize > 0 ? e.apkSize : undefined;
    const sha256 = typeof e.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(e.sha256) ? e.sha256.toLowerCase() : undefined;
    const publishedAt = typeof e.publishedAt === 'string' ? e.publishedAt : '';
    return {
      version,
      tag,
      publishedAt,
      android: {
        version,
        tag,
        url: e.apkUrl,
        filename: e.apkName,
        ...(sizeBytes !== undefined ? { sizeBytes } : {}),
        ...(sha256 ? { sha256 } : {}),
        minOs: ANDROID_MIN_OS,
      },
    };
  }
  return null;
}

export function fallbackClientsResponse(): LatestClientsResponse {
  return {
    source: 'fallback',
    ios: { appStoreUrl: IOS_APP_STORE_URL, minOs: IOS_MIN_OS },
    stable: null,
  };
}

export type ClientsFetch = (url: string, init: RequestInit) => Promise<Response>;

/**
 * Reads and caches client release metadata from `dl.orbitd.io` (`clients.json`, falling back to
 * `appcast.xml` and `android/feed.json` on the same host), returning only stable releases plus
 * the App Store link. Never points downloads at GitHub and never throws.
 */
@Injectable()
export class ClientsService {
  private cached: { value: LatestClientsResponse; expiresAt: number } | null = null;
  private inflight: Promise<LatestClientsResponse> | null = null;

  constructor(
    private readonly fetchImpl: ClientsFetch = (url, init) => fetch(url, init),
    private readonly manifestUrl: string = process.env.CLIENTS_MANIFEST_URL || CLIENTS_MANIFEST_URL,
    private readonly now: () => number = () => Date.now(),
    private readonly appcastUrl: string = process.env.MACOS_APPCAST_URL || MACOS_APPCAST_URL,
    private readonly androidFeedUrl: string = process.env.ANDROID_FEED_URL || ANDROID_FEED_URL,
  ) {}

  async getLatest(): Promise<LatestClientsResponse> {
    const t = this.now();
    if (this.cached && t < this.cached.expiresAt) {
      return this.cached.value;
    }
    if (!this.inflight) {
      this.inflight = this.refresh().finally(() => {
        this.inflight = null;
      });
    }
    return this.inflight;
  }

  private async fetchWithTimeout(url: string, init: RequestInit = {}): Promise<Response | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await this.fetchImpl(url, { ...init, signal: controller.signal });
      return res.ok ? res : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private async refresh(): Promise<LatestClientsResponse> {
    let base: LatestClientsResponse | null = null;

    const manifestRes = await this.fetchWithTimeout(this.manifestUrl, {
      headers: { accept: 'application/json' },
    });
    if (manifestRes) {
      try {
        base = parseClientsManifest(await manifestRes.json());
      } catch {
        base = null;
      }
    }

    // If clients.json already carries both stable artifacts, we are done.
    if (base?.stable?.macos && base.stable.android) {
      this.cached = { value: base, expiresAt: this.now() + CACHE_TTL_MS };
      return base;
    }

    // Fill any missing platform from the live dl.orbitd.io update feeds (appcast.xml / android/feed.json).
    const [macosEntry, androidEntry] = await Promise.all([
      base?.stable?.macos
        ? Promise.resolve(null)
        : this.fetchWithTimeout(this.appcastUrl, { headers: { accept: 'application/xml, text/xml' } }).then(
            async (res) => {
              if (!res) return null;
              const parsed = parseStableMacosFromAppcast(await res.text());
              if (!parsed) return null;
              const head = await this.fetchWithTimeout(parsed.macos.url, { method: 'HEAD' });
              const len = Number(head?.headers.get('content-length') ?? '');
              if (Number.isFinite(len) && len > 0) parsed.macos.sizeBytes = len;
              return parsed;
            },
          ),
      base?.stable?.android
        ? Promise.resolve(null)
        : this.fetchWithTimeout(this.androidFeedUrl, { headers: { accept: 'application/json' } }).then(async (res) => {
            if (!res) return null;
            try {
              return parseStableAndroidFromFeed(await res.json());
            } catch {
              return null;
            }
          }),
    ]);

    const macos = base?.stable?.macos ?? macosEntry?.macos ?? null;
    const android = base?.stable?.android ?? androidEntry?.android ?? null;
    const anchor = base?.stable ?? macosEntry ?? androidEntry;

    if (anchor && (macos || android)) {
      const value: LatestClientsResponse = {
        source: base ? 'manifest' : 'feeds',
        ios: base?.ios ?? { appStoreUrl: IOS_APP_STORE_URL, minOs: IOS_MIN_OS },
        stable: {
          version: anchor.version,
          tag: anchor.tag,
          publishedAt: anchor.publishedAt,
          macos,
          android,
        },
      };
      this.cached = { value, expiresAt: this.now() + CACHE_TTL_MS };
      return value;
    }

    if (this.cached) {
      this.cached = { value: this.cached.value, expiresAt: this.now() + 15_000 };
      return this.cached.value;
    }
    const fallback = fallbackClientsResponse();
    this.cached = { value: fallback, expiresAt: this.now() + 15_000 };
    return fallback;
  }
}
