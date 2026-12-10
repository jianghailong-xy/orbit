import { Injectable } from '@nestjs/common';
import {
  CLIENTS_MANIFEST_URL,
  GITHUB_RELEASES_URL,
  IOS_APP_STORE_URL,
  IOS_MIN_OS,
  type ClientArtifact,
  type ClientChannelRelease,
  type LatestClientsResponse,
} from '@orbit/shared';

const CACHE_TTL_MS = 60_000;
const FETCH_TIMEOUT_MS = 3_000;

function isHttpsUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    return new URL(value).protocol === 'https:';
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
    !isHttpsUrl(r.url) ||
    typeof r.filename !== 'string' ||
    typeof r.sizeBytes !== 'number' ||
    !Number.isFinite(r.sizeBytes) ||
    r.sizeBytes < 0 ||
    typeof r.sha256 !== 'string'
  ) {
    return null;
  }
  return {
    version: r.version,
    tag: r.tag,
    url: r.url,
    filename: r.filename,
    sizeBytes: r.sizeBytes,
    sha256: r.sha256,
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
    typeof r.publishedAt !== 'string' ||
    !isHttpsUrl(r.releaseNotesUrl)
  ) {
    return null;
  }
  return {
    version: r.version,
    tag: r.tag,
    publishedAt: r.publishedAt,
    releaseNotesUrl: r.releaseNotesUrl,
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
    releasesUrl: GITHUB_RELEASES_URL,
  };
}

export function fallbackClientsResponse(): LatestClientsResponse {
  return {
    source: 'fallback',
    ios: { appStoreUrl: IOS_APP_STORE_URL, minOs: IOS_MIN_OS },
    stable: null,
    releasesUrl: GITHUB_RELEASES_URL,
  };
}

export type ClientsFetch = (url: string, init: RequestInit) => Promise<Response>;

/**
 * Reads and caches the published Cloudflare R2 client manifest (`dl.orbitd.io/clients.json`),
 * returning only the stable channel and App Store link. Never throws: an unreachable or absent
 * manifest (air-gapped self-hosted deployment, transient R2 blip, or before the first publish)
 * falls back to the last good copy or the static App Store + GitHub Releases fallback.
 */
@Injectable()
export class ClientsService {
  private cached: { value: LatestClientsResponse; expiresAt: number } | null = null;
  private inflight: Promise<LatestClientsResponse> | null = null;

  constructor(
    private readonly fetchImpl: ClientsFetch = (url, init) => fetch(url, init),
    private readonly manifestUrl: string = process.env.CLIENTS_MANIFEST_URL || CLIENTS_MANIFEST_URL,
    private readonly now: () => number = () => Date.now(),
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

  private async refresh(): Promise<LatestClientsResponse> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await this.fetchImpl(this.manifestUrl, {
        headers: { accept: 'application/json' },
        signal: controller.signal,
      });
      if (res.ok) {
        const parsed = parseClientsManifest(await res.json());
        if (parsed) {
          this.cached = { value: parsed, expiresAt: this.now() + CACHE_TTL_MS };
          return parsed;
        }
      }
    } catch {
      // Unreachable R2, timeout, or invalid JSON — degrade gracefully below.
    } finally {
      clearTimeout(timer);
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
