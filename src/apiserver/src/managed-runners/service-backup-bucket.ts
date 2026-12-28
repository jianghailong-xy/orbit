import { sigV4PresignedQuery, sigV4Encode, type SigV4Credentials } from '../files/s3-file-store';

/** The bucket App backups go to, outside the cluster (docs/cloud-services-design.md §9.8). */
export interface ServiceBackupConfig {
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
}

const ENV = {
  endpoint: 'ORBIT_SERVICE_BACKUP_S3_ENDPOINT',
  bucket: 'ORBIT_SERVICE_BACKUP_S3_BUCKET',
  region: 'ORBIT_SERVICE_BACKUP_S3_REGION',
  accessKeyId: 'ORBIT_SERVICE_BACKUP_S3_ACCESS_KEY_ID',
  secretAccessKey: 'ORBIT_SERVICE_BACKUP_S3_SECRET_ACCESS_KEY',
} as const;

/** Null while backups are off: none is set, or, which is said by name and never by value, not all are, or one is no use. */
export function serviceBackupConfig(get: (name: string) => string | undefined, warn: (line: string) => void): ServiceBackupConfig | null {
  const values = Object.entries(ENV).map(([field, name]) => [field, name, get(name)?.trim() ?? ''] as const);
  if (values.every(([, , value]) => !value)) return null;
  const missing = values.filter(([, , value]) => !value).map(([, name]) => name);
  if (missing.length) {
    warn(`App backups are off: ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not set, and the others are.`);
    return null;
  }
  const config = Object.fromEntries(values.map(([field, , value]) => [field, value])) as unknown as ServiceBackupConfig;
  if (!URL.canParse(config.endpoint)) {
    warn(`App backups are off: ${ENV.endpoint} is not a URL.`);
    return null;
  }
  return config;
}

export interface BackupObject {
  key: string;
  size: number;
}

/** A signed request: its URL, and the headers to send with it as they were signed. */
export interface SignedRequest {
  url: string;
  headers: Record<string, string>;
}

const URL_SECONDS = 15 * 60;
const REQUEST_TIMEOUT_MS = 60_000;

/** What the worker needs of the bucket. */
export interface ServiceBackupBucket {
  signPut(key: string, size: number, sha256: string): SignedRequest;
  signGet(method: 'GET' | 'HEAD', key: string): SignedRequest;
  list(prefix: string): Promise<BackupObject[]>;
  /** False when the bucket refused: its lock keeps an object for 15 days. */
  remove(key: string): Promise<boolean>;
}

export class S3ServiceBackupBucket implements ServiceBackupBucket {
  private readonly endpoint: URL;
  private readonly credentials: SigV4Credentials;

  constructor(private readonly config: ServiceBackupConfig) {
    this.endpoint = new URL(config.endpoint);
    this.credentials = { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey, region: config.region, service: 's3' };
  }

  /** Signed for these bytes alone, and only where nothing is yet. */
  signPut(key: string, size: number, sha256: string): SignedRequest {
    const headers = { 'x-amz-checksum-sha256': Buffer.from(sha256, 'hex').toString('base64'), 'if-none-match': '*' };
    return { url: this.sign('PUT', key, { ...headers, 'content-length': String(size) }), headers };
  }

  signGet(method: 'GET' | 'HEAD', key: string): SignedRequest {
    return { url: this.sign(method, key), headers: {} };
  }

  async list(prefix: string): Promise<BackupObject[]> {
    const objects: BackupObject[] = [];
    let token: string | undefined;
    do {
      const response = await this.fetch('GET', this.sign('GET', '', {}, {
        'list-type': '2', prefix, ...(token ? { 'continuation-token': token } : {}),
      }));
      const body = await response.text();
      if (!response.ok) throw new Error(`The backup storage answered ${response.status} to a list.`);
      for (const [, item] of body.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
        objects.push({ key: /<Key>([^<]*)<\/Key>/.exec(item!)![1]!, size: Number(/<Size>(\d+)<\/Size>/.exec(item!)![1]) });
      }
      token = /<IsTruncated>true</.test(body) ? /<NextContinuationToken>([^<]*)</.exec(body)?.[1] : undefined;
    } while (token);
    return objects;
  }

  async remove(key: string): Promise<boolean> {
    const response = await this.fetch('DELETE', this.sign('DELETE', key));
    await response.arrayBuffer();
    if (response.ok || response.status === 404) return true;
    if (response.status === 403 || response.status === 409) return false;
    throw new Error(`The backup storage answered ${response.status} to a delete.`);
  }

  /** The error of a failed request can hold its signed URL, so it is not passed on. */
  private async fetch(method: string, url: string): Promise<Response> {
    try {
      return await fetch(url, { method, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch {
      throw new Error('The backup storage could not be reached.');
    }
  }

  private sign(method: string, key: string, headers: Record<string, string> = {}, query: Record<string, string> = {}): string {
    const path = `${this.endpoint.pathname.replace(/\/+$/, '')}/${[this.config.bucket, ...(key ? key.split('/') : [])].map(sigV4Encode).join('/')}`;
    const at = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    const signed = sigV4PresignedQuery({ method, path, query, headers: { host: this.endpoint.host, ...headers } }, this.credentials, at, URL_SECONDS);
    return `${this.endpoint.origin}${path}?${signed}`;
  }
}
