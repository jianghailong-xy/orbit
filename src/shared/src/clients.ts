/**
 * Shared contract for native client downloads (`dl.orbitd.io/clients.json` and `GET /api/clients/latest`).
 *
 * All direct client downloads (macOS DMG and Android APK) are hosted on `dl.orbitd.io`; iOS is
 * distributed through the Apple App Store. The web `/download` page reads the public endpoint on
 * the apiserver rather than fetching R2 directly from the browser, keeping the strict
 * `connect-src 'self' blob:` CSP intact and avoiding R2 CORS dependencies.
 */

export const IOS_APP_STORE_URL = 'https://apps.apple.com/app/id6787379959';
export const IOS_MIN_OS = 'iOS 17+';
export const MACOS_MIN_OS = 'macOS 14+';
export const ANDROID_MIN_OS = 'Android 10+';
export const CLIENTS_MANIFEST_URL = 'https://dl.orbitd.io/clients.json';
export const MACOS_APPCAST_URL = 'https://dl.orbitd.io/appcast.xml';
export const ANDROID_FEED_URL = 'https://dl.orbitd.io/android/feed.json';

export interface ClientArtifact {
  version: string;
  tag: string;
  url: string;
  filename: string;
  sizeBytes?: number;
  sha256?: string;
  arch?: string;
  minOs?: string;
}

export interface ClientChannelRelease {
  version: string;
  tag: string;
  publishedAt: string;
  macos: ClientArtifact | null;
  android: ClientArtifact | null;
}

export interface ClientsIosInfo {
  appStoreUrl: string;
  minOs: string;
}

export interface ClientsManifest {
  schemaVersion: 1;
  updatedAt: string;
  ios: ClientsIosInfo;
  channels: {
    stable: ClientChannelRelease | null;
    beta: ClientChannelRelease | null;
  };
}

/** Public answer of `GET /api/clients/latest`: stable channel only by default, plus App Store info. */
export interface LatestClientsResponse {
  source: 'manifest' | 'feeds' | 'fallback';
  ios: ClientsIosInfo;
  stable: ClientChannelRelease | null;
}
