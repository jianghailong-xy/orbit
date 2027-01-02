/** Cloudflare for SaaS custom hostnames client (docs/app-domains-design.md §6.1, §6.2, §6.4). */

export interface CloudflareCustomHostname {
  id: string;
  hostname: string;
  status: string;
  sslStatus: string;
  verificationErrors: string[];
  sslValidationErrors: string[];
}

export interface CloudflareCustomHostnamesClient {
  create(hostname: string): Promise<CloudflareCustomHostname>;
  get(id: string): Promise<CloudflareCustomHostname | null>;
  /** Triggers Cloudflare to re-validate a pending custom hostname ("Check now", §4.2). */
  refresh(id: string): Promise<CloudflareCustomHostname | null>;
  /** Deletes the custom hostname. Returns true when deleted or already absent (404); throws on transient error. */
  delete(id: string): Promise<boolean>;
  findByHostname(hostname: string): Promise<CloudflareCustomHostname | null>;
}

const REQUEST_TIMEOUT_MS = 15_000;

interface CfApiEnvelope<T> {
  success?: boolean;
  result?: T;
  errors?: Array<{ code?: number; message?: string }>;
}

interface CfHostnameRecord {
  id?: string;
  hostname?: string;
  status?: string;
  verification_errors?: string[];
  ssl?: {
    status?: string;
    validation_errors?: Array<{ message?: string }>;
  };
}

function toCustomHostname(raw: CfHostnameRecord): CloudflareCustomHostname {
  return {
    id: String(raw.id ?? ''),
    hostname: String(raw.hostname ?? '').toLowerCase(),
    status: String(raw.status ?? 'unknown'),
    sslStatus: String(raw.ssl?.status ?? 'unknown'),
    verificationErrors: Array.isArray(raw.verification_errors) ? raw.verification_errors.map(String) : [],
    sslValidationErrors: Array.isArray(raw.ssl?.validation_errors)
      ? raw.ssl!.validation_errors.map((e) => String(e?.message ?? '')).filter(Boolean)
      : [],
  };
}

export class HttpCloudflareCustomHostnamesClient implements CloudflareCustomHostnamesClient {
  private readonly baseUrl: string;

  constructor(
    private readonly zoneId: string,
    private readonly apiToken: string,
    apiBase = 'https://api.cloudflare.com/client/v4',
  ) {
    this.baseUrl = `${apiBase.replace(/\/+$/, '')}/zones/${encodeURIComponent(zoneId)}/custom_hostnames`;
  }

  async create(hostname: string): Promise<CloudflareCustomHostname> {
    const res = await this.request<CfHostnameRecord>('POST', '', {
      hostname,
      ssl: { method: 'http', type: 'dv', settings: { min_tls_version: '1.2' } },
    });
    if (!res.ok || !res.body?.success || !res.body.result?.id) {
      const msg = res.body?.errors?.map((e) => e.message).filter(Boolean).join('; ') || `HTTP ${res.status}`;
      throw new Error(`Cloudflare custom hostname create failed: ${msg}`);
    }
    return toCustomHostname(res.body.result);
  }

  async get(id: string): Promise<CloudflareCustomHostname | null> {
    const res = await this.request<CfHostnameRecord>('GET', `/${encodeURIComponent(id)}`);
    if (res.status === 404) return null;
    if (!res.ok || !res.body?.success || !res.body.result?.id) {
      throw new Error(`Cloudflare custom hostname get failed: HTTP ${res.status}`);
    }
    return toCustomHostname(res.body.result);
  }

  async refresh(id: string): Promise<CloudflareCustomHostname | null> {
    const res = await this.request<CfHostnameRecord>('PATCH', `/${encodeURIComponent(id)}`, {
      ssl: { method: 'http', type: 'dv' },
    });
    if (res.status === 404) return null;
    if (!res.ok || !res.body?.success || !res.body.result?.id) {
      throw new Error(`Cloudflare custom hostname refresh failed: HTTP ${res.status}`);
    }
    return toCustomHostname(res.body.result);
  }

  async delete(id: string): Promise<boolean> {
    const res = await this.request<unknown>('DELETE', `/${encodeURIComponent(id)}`);
    if (res.status === 404) return true;
    if (res.ok && res.body?.success !== false) return true;
    const msg = res.body?.errors?.map((e) => e.message).filter(Boolean).join('; ') || `HTTP ${res.status}`;
    throw new Error(`Cloudflare custom hostname delete failed: ${msg}`);
  }

  async findByHostname(hostname: string): Promise<CloudflareCustomHostname | null> {
    const res = await this.request<CfHostnameRecord[]>('GET', `?hostname=${encodeURIComponent(hostname)}`);
    if (!res.ok || !res.body?.success || !Array.isArray(res.body.result)) {
      throw new Error(`Cloudflare custom hostname lookup failed: HTTP ${res.status}`);
    }
    const found = res.body.result.find((r) => String(r.hostname ?? '').toLowerCase() === hostname.toLowerCase());
    return found?.id ? toCustomHostname(found) : null;
  }

  private async request<T>(method: string, suffix: string, body?: unknown): Promise<{
    ok: boolean;
    status: number;
    body: CfApiEnvelope<T> | null;
  }> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${suffix}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.apiToken}`,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new Error('Cloudflare API could not be reached.');
    }
    let parsed: CfApiEnvelope<T> | null = null;
    try {
      parsed = (await response.json()) as CfApiEnvelope<T>;
    } catch {
      parsed = null;
    }
    return { ok: response.ok, status: response.status, body: parsed };
  }
}
