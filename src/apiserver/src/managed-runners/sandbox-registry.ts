import { createHash } from 'node:crypto';
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { request as httpsRequest } from 'node:https';
import { isIP, type LookupFunction } from 'node:net';

/**
 * What the sandbox manager reads of an image before anything runs it (docs/sandbox-design.md §4.5): the digest it is
 * pinned to, the `Env` and `WorkingDir` of its configuration, and the size of its compressed layers, which may not
 * pass 4 GiB. Read from the registry with the Docker Registry HTTP API v2 / OCI distribution API, anonymously: v1 has
 * no private registries.
 *
 * The reference is the agent's, so the registry is anyone's. Every request goes out over HTTPS to a public IPv4
 * address only, checked where the connection is made (a name that resolves to a private address is refused, and so is
 * a redirect to one), so a reference can never make the apiserver call the cluster, Ceph's host or the deployment's
 * own registry. Every document is checked against the digest it was asked for or reported under, and every answer is
 * bounded in size and time.
 *
 * The platform is the cluster's: linux/amd64, as .3 and the lab are.
 */

/** The compressed layers an image may have (§4.5). */
export const SANDBOX_IMAGE_MAX_COMPRESSED_BYTES = 4 * 2 ** 30;

export const SANDBOX_IMAGE_PLATFORM = { os: 'linux', architecture: 'amd64' } as const;

export interface ResolvedSandboxImage {
  /** The manifest of the image that runs, `sha256:<64 hex>`: a platform manifest, never an index. */
  digest: string;
  /** The configuration's `Env`, as `NAME=value`, in its order. */
  env: string[];
  /** The configuration's `WorkingDir`, or null when it names none. */
  workingDir: string | null;
  /** The configuration's `User`, or null when it names none. A sandbox runs as root whatever it says; an App does not. */
  user?: string | null;
  /** The configuration's `Volumes` (VOLUME in a Dockerfile), as written: the paths an App made of it keeps. */
  volumes?: string[];
  /** The compressed layers' bytes, summed. */
  sizeBytes: number;
}

export interface SandboxImageResolver {
  resolve(imageRef: string): Promise<ResolvedSandboxImage>;
}

/**
 * The default image (`sandbox.defaultImage` in the profile): `orbit-sandbox`, shipped with each release to the
 * deployment's own registry (deploy/two-stage/publish-sandbox-images.sh prints this section). It is named by digest and
 * described here, with what RESOLVING would otherwise read from a registry, so a create that names no image makes no
 * registry call: the deployment's registry is private, and an agent's reference is never resolved there.
 */
export interface SandboxDefaultImage {
  /** `<repository>@sha256:<64 hex>`, as the unpack Pod pulls it. */
  image: string;
  /** Its configuration's `Env`. */
  env: string[];
  /** Its configuration's `WorkingDir`, or null for none. */
  workingDir: string | null;
  /** Its compressed layers' bytes: within SANDBOX_IMAGE_MAX_COMPRESSED_BYTES. */
  sizeBytes: number;
}

const PINNED_IMAGE = /^[^\s@]+@sha256:[0-9a-f]{64}$/;

/** Check `sandbox.defaultImage` as a profile gives it. Every problem is reported; the value is returned as written. */
export function parseSandboxDefaultImage(value: unknown, problems: string[]): SandboxDefaultImage {
  const where = 'sandbox.defaultImage';
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    problems.push(`${where} must be an object (image, env, workingDir, sizeBytes)`);
    return value as SandboxDefaultImage;
  }
  const { image, env, workingDir, sizeBytes } = value as Record<string, unknown>;
  if (typeof image !== 'string' || !PINNED_IMAGE.test(image)) problems.push(`${where}.image must be pinned by digest (<repository>@sha256:<64 hex>)`);
  if (!Array.isArray(env) || env.length > 1000 || env.some((e) => typeof e !== 'string' || !/^[^=]+=/.test(e))) {
    problems.push(`${where}.env must be a list of NAME=value strings, as the image's configuration has them`);
  }
  if (workingDir !== null && (typeof workingDir !== 'string' || !workingDir.startsWith('/'))) problems.push(`${where}.workingDir must be an absolute path, or null`);
  if (typeof sizeBytes !== 'number' || !Number.isSafeInteger(sizeBytes) || sizeBytes < 1 || sizeBytes > SANDBOX_IMAGE_MAX_COMPRESSED_BYTES) {
    problems.push(`${where}.sizeBytes must be its compressed layers' bytes, from 1 to ${SANDBOX_IMAGE_MAX_COMPRESSED_BYTES} (4 GiB)`);
  }
  return value as SandboxDefaultImage;
}

/** What RESOLVING takes from the profile for the default image, instead of from a registry. */
export function resolvedDefaultImage(preset: SandboxDefaultImage): ResolvedSandboxImage {
  return { digest: preset.image.slice(preset.image.indexOf('@') + 1), env: [...preset.env], workingDir: preset.workingDir, sizeBytes: preset.sizeBytes };
}

/** Why an image cannot be a sandbox, for certain: the create fails at once, with this message (in English). */
export class SandboxImageRefused extends Error {
  constructor(
    readonly code:
      | 'IMAGE_REFERENCE_INVALID'
      | 'IMAGE_NOT_FOUND'
      | 'IMAGE_NOT_PUBLIC'
      | 'IMAGE_TOO_LARGE'
      | 'IMAGE_PLATFORM_MISSING'
      | 'IMAGE_UNSUPPORTED'
      | 'REGISTRY_NOT_PUBLIC',
    message: string,
  ) {
    super(message);
    this.name = 'SandboxImageRefused';
  }
}

// ---- references ---------------------------------------------------------------------------------------------------

export interface ImageReference {
  /** The host the registry API is reached at, with its port when it names one. */
  registry: string;
  /** The repository, as the API addresses it (`library/postgres`). */
  repository: string;
  /** A tag, or a digest (`sha256:…`). */
  reference: string;
}

const DOCKER_HUB = 'registry-1.docker.io';
const COMPONENT = /^[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*$/;
const TAG = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;
const DIGEST = /^sha256:[0-9a-f]{64}$/;
const HOST = /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)(?:\.(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?))*(?::[0-9]{1,5})?$/;

/**
 * A reference as `docker pull` reads it: `postgres:17`, `ubuntu`, `ghcr.io/org/img:tag`, `img@sha256:…`. The first
 * component is a registry when it has a dot or a port, or is `localhost`; otherwise the image is on Docker Hub, where a
 * one-component name is in `library/`. A tag beside a digest is ignored, as the digest decides.
 */
export function parseImageReference(input: string): ImageReference {
  const refused = (why: string) => new SandboxImageRefused('IMAGE_REFERENCE_INVALID', `"${input}" is not an image reference: ${why}.`);
  const text = input.trim();
  if (!text || text !== input || text.length > 512) throw refused('it is empty, too long or has surrounding spaces');
  let rest = text;
  let digest: string | null = null;
  const at = rest.indexOf('@');
  if (at >= 0) {
    digest = rest.slice(at + 1);
    rest = rest.slice(0, at);
    if (!DIGEST.test(digest)) throw refused('its digest is not sha256 and 64 hex digits');
  }
  const parts = rest.split('/');
  let registry = DOCKER_HUB;
  if (parts.length > 1 && (parts[0].includes('.') || parts[0].includes(':') || parts[0] === 'localhost')) {
    registry = parts.shift()!;
    if (!HOST.test(registry)) throw refused(`"${registry}" is not a registry host`);
    if (registry === 'docker.io' || registry === 'index.docker.io') registry = DOCKER_HUB;
  }
  let last = parts[parts.length - 1];
  let tag = 'latest';
  const colon = last.lastIndexOf(':');
  if (colon >= 0) {
    tag = last.slice(colon + 1);
    last = last.slice(0, colon);
    parts[parts.length - 1] = last;
    if (!TAG.test(tag)) throw refused(`"${tag}" is not a tag`);
  }
  if (parts.length === 0 || parts.some((p) => !COMPONENT.test(p))) throw refused('its name has a component that is not lowercase letters, digits and separators');
  if (registry === DOCKER_HUB && parts.length === 1) parts.unshift('library');
  return { registry, repository: parts.join('/'), reference: digest ?? tag };
}

// ---- the wire ----------------------------------------------------------------------------------------------------

export interface RegistryResponse {
  status: number;
  /** Lower-case names. */
  headers: Record<string, string>;
  body: Buffer;
}

/** One GET, following no redirect. `maxBytes` bounds the body; more is an error. */
export type RegistryTransport = (url: URL, headers: Record<string, string>, maxBytes: number) => Promise<RegistryResponse>;

/** Not a definite answer: worth another try within the RESOLVING deadline. */
export class RegistryUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RegistryUnavailable';
  }
}

/** Whether an IPv4 address is one anyone on the internet could be: not private, shared, loopback, link-local or reserved. */
export function publicIpv4(address: string): boolean {
  if (isIP(address) !== 4) return false;
  const [a, b, c] = address.split('.').map(Number);
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false;
  if (a === 192 && b === 88 && c === 99) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  if (a === 198 && b === 51 && c === 100) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  return true;
}

/**
 * The connection's name lookup: IPv4 only, and only public addresses. Node calls it for every connection it makes to a
 * name, so the address checked is the address connected to.
 */
export function publicLookup(resolve: typeof dnsLookup = dnsLookup): LookupFunction {
  return (hostname, options, callback) => {
    resolve(hostname, { family: 4, all: true }, (error, addresses) => {
      const answer = callback as (error: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;
      if (error) return answer(error, '', 4);
      const list = (addresses as unknown as LookupAddress[]).map((a) => a.address);
      const usable = list.filter(publicIpv4);
      if (usable.length === 0) {
        return answer(Object.assign(new Error(`${hostname} has no public IPv4 address (${list.join(', ') || 'none'})`), { code: 'ENOTPUBLIC' }), '', 4);
      }
      // A caller that asks for every address (net.connect's family autoselection) gets every public one.
      if ((options as { all?: boolean } | undefined)?.all) answer(null, usable.map((address) => ({ address, family: 4 })));
      else answer(null, usable[0], 4);
    });
  };
}

const REQUEST_TIMEOUT_MS = 20_000;

/** The transport the apiserver uses: HTTPS to public addresses only. */
export const publicHttpsTransport: RegistryTransport = (url, headers, maxBytes) =>
  new Promise((resolve, reject) => {
    if (url.protocol !== 'https:') return reject(new SandboxImageRefused('REGISTRY_NOT_PUBLIC', `the registry must be reached over https, not ${url.protocol}`));
    const literal = url.hostname.replace(/^\[|\]$/g, '');
    if (isIP(literal) && !publicIpv4(literal)) {
      return reject(new SandboxImageRefused('REGISTRY_NOT_PUBLIC', `${url.hostname} is not a public address; private registries are not in v1`));
    }
    // Idle and whole: a registry that trickles its answer is cut off as one that is silent.
    const req = httpsRequest(url, { method: 'GET', headers, lookup: publicLookup(), timeout: REQUEST_TIMEOUT_MS }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxBytes) {
          req.destroy(new Error(`the answer from ${url.host} is over ${maxBytes} bytes`));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        clearTimeout(whole);
        const flat: Record<string, string> = {};
        for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) flat[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : v;
        resolve({ status: res.statusCode ?? 0, headers: flat, body: Buffer.concat(chunks) });
      });
      res.on('error', (e) => reject(new RegistryUnavailable(`${url.host}: ${e.message}`)));
    });
    const whole = setTimeout(() => req.destroy(new Error(`${url.host} did not answer within ${REQUEST_TIMEOUT_MS / 1000} s`)), REQUEST_TIMEOUT_MS);
    whole.unref();
    req.on('timeout', () => req.destroy(new Error(`${url.host} did not answer within ${REQUEST_TIMEOUT_MS / 1000} s`)));
    req.on('error', (e: NodeJS.ErrnoException) => {
      clearTimeout(whole);
      if (e.code === 'ENOTPUBLIC') reject(new SandboxImageRefused('REGISTRY_NOT_PUBLIC', `${e.message}; private registries are not in v1`));
      else reject(new RegistryUnavailable(`${url.host}: ${e.message}`));
    });
    req.end();
  });

// ---- the resolver -------------------------------------------------------------------------------------------------

const INDEX_TYPES = ['application/vnd.oci.image.index.v1+json', 'application/vnd.docker.distribution.manifest.list.v2+json'];
const MANIFEST_TYPES = ['application/vnd.oci.image.manifest.v1+json', 'application/vnd.docker.distribution.manifest.v2+json'];
const ACCEPT = [...INDEX_TYPES, ...MANIFEST_TYPES].join(', ');
const DOCUMENT_MAX_BYTES = 4 * 2 ** 20;
const TOKEN_MAX_BYTES = 64 * 2 ** 10;
const MAX_REDIRECTS = 5;

interface Manifest {
  mediaType?: string;
  manifests?: Array<{ digest?: string; mediaType?: string; platform?: { os?: string; architecture?: string } }>;
  config?: { digest?: string };
  layers?: Array<{ size?: number }>;
}

function sha256(body: Buffer): string {
  return `sha256:${createHash('sha256').update(body).digest('hex')}`;
}

/** `Bearer realm="…",service="…",scope="…"` as a map, or null for any other challenge. */
function bearerChallenge(header: string | undefined): Record<string, string> | null {
  if (!header || !/^Bearer\s/i.test(header)) return null;
  const params: Record<string, string> = {};
  for (const m of header.slice(header.indexOf(' ') + 1).matchAll(/([a-zA-Z]+)="([^"]*)"/g)) params[m[1].toLowerCase()] = m[2];
  return params.realm ? params : null;
}

export class RegistryImageResolver implements SandboxImageResolver {
  constructor(private readonly transport: RegistryTransport = publicHttpsTransport) {}

  async resolve(imageRef: string): Promise<ResolvedSandboxImage> {
    const ref = parseImageReference(imageRef);
    const session = new RegistrySession(this.transport, ref);
    let { body, digest } = await session.manifest(ref.reference);
    let manifest = parseJson<Manifest>(body, `the manifest of ${imageRef}`);
    const type = manifest.mediaType ?? (manifest.manifests ? INDEX_TYPES[0] : MANIFEST_TYPES[0]);
    if (INDEX_TYPES.includes(type) || manifest.manifests) {
      const entry = (manifest.manifests ?? []).find(
        (m) => m.platform?.os === SANDBOX_IMAGE_PLATFORM.os && m.platform?.architecture === SANDBOX_IMAGE_PLATFORM.architecture && m.digest && DIGEST.test(m.digest),
      );
      if (!entry) {
        throw new SandboxImageRefused('IMAGE_PLATFORM_MISSING', `${imageRef} has no ${SANDBOX_IMAGE_PLATFORM.os}/${SANDBOX_IMAGE_PLATFORM.architecture} image, which is what sandboxes run.`);
      }
      ({ body, digest } = await session.manifest(entry.digest!));
      manifest = parseJson<Manifest>(body, `the ${SANDBOX_IMAGE_PLATFORM.architecture} manifest of ${imageRef}`);
    }
    if (manifest.mediaType && !MANIFEST_TYPES.includes(manifest.mediaType)) {
      throw new SandboxImageRefused('IMAGE_UNSUPPORTED', `${imageRef} is a ${manifest.mediaType}, which sandboxes cannot run.`);
    }
    const configDigest = manifest.config?.digest;
    if (!configDigest || !DIGEST.test(configDigest) || !Array.isArray(manifest.layers)) {
      throw new SandboxImageRefused('IMAGE_UNSUPPORTED', `the manifest of ${imageRef} names no image configuration and layers.`);
    }
    let sizeBytes = 0;
    for (const layer of manifest.layers) {
      if (typeof layer.size !== 'number' || !Number.isSafeInteger(layer.size) || layer.size < 0) {
        throw new SandboxImageRefused('IMAGE_UNSUPPORTED', `the manifest of ${imageRef} has a layer with no size.`);
      }
      sizeBytes += layer.size;
    }
    if (sizeBytes > SANDBOX_IMAGE_MAX_COMPRESSED_BYTES) {
      throw new SandboxImageRefused(
        'IMAGE_TOO_LARGE',
        `${imageRef} has ${(sizeBytes / 2 ** 30).toFixed(2)} GiB of compressed layers, over the sandbox ceiling of ${SANDBOX_IMAGE_MAX_COMPRESSED_BYTES / 2 ** 30} GiB.`,
      );
    }
    const config = parseJson<{ config?: { Env?: unknown; WorkingDir?: unknown; User?: unknown; Volumes?: unknown } }>(await session.blob(configDigest), `the configuration of ${imageRef}`);
    const env = Array.isArray(config.config?.Env) ? config.config!.Env.filter((e): e is string => typeof e === 'string') : [];
    const workingDir = typeof config.config?.WorkingDir === 'string' && config.config.WorkingDir !== '' ? config.config.WorkingDir : null;
    const user = typeof config.config?.User === 'string' && config.config.User !== '' ? config.config.User : null;
    const declared = config.config?.Volumes;
    const volumes = declared && typeof declared === 'object' && !Array.isArray(declared) ? Object.keys(declared) : [];
    return { digest, env, workingDir, user, volumes, sizeBytes };
  }
}

function parseJson<T>(body: Buffer, what: string): T {
  try {
    return JSON.parse(body.toString('utf8')) as T;
  } catch {
    throw new SandboxImageRefused('IMAGE_UNSUPPORTED', `${what} is not JSON.`);
  }
}

/** One image's conversation with its registry: the token it was given, reused for each request. */
class RegistrySession {
  private token: string | null = null;

  constructor(
    private readonly transport: RegistryTransport,
    private readonly ref: ImageReference,
  ) {}

  private url(path: string): URL {
    return new URL(`https://${this.ref.registry}/v2/${this.ref.repository}/${path}`);
  }

  /** A manifest, by tag or digest, with the digest it is known by: checked against the one asked for, if any. */
  async manifest(reference: string): Promise<{ body: Buffer; digest: string }> {
    const response = await this.get(this.url(`manifests/${reference}`), { accept: ACCEPT }, DOCUMENT_MAX_BYTES);
    const digest = sha256(response.body);
    if (DIGEST.test(reference) && digest !== reference) {
      throw new RegistryUnavailable(`the registry answered ${reference} with a document whose digest is ${digest}`);
    }
    return { body: response.body, digest };
  }

  /** A blob by digest, checked against it. */
  async blob(digest: string): Promise<Buffer> {
    const response = await this.get(this.url(`blobs/${digest}`), {}, DOCUMENT_MAX_BYTES);
    if (sha256(response.body) !== digest) throw new RegistryUnavailable(`the registry answered ${digest} with other bytes`);
    return response.body;
  }

  /** A GET with the registry's token, fetched once when it asks for one, following its redirects to other hosts. */
  private async get(url: URL, headers: Record<string, string>, maxBytes: number): Promise<RegistryResponse> {
    let response = await this.follow(url, headers, maxBytes);
    if (response.status === 401 && this.token === null) {
      const challenge = bearerChallenge(response.headers['www-authenticate']);
      if (!challenge) throw new SandboxImageRefused('IMAGE_NOT_PUBLIC', `${this.ref.registry} asks for credentials, and sandboxes pull public images only.`);
      this.token = await this.fetchToken(challenge);
      response = await this.follow(url, headers, maxBytes);
    }
    if (response.status === 200) return response;
    const name = `${this.ref.registry}/${this.ref.repository}`;
    if (response.status === 401 || response.status === 403) {
      throw new SandboxImageRefused('IMAGE_NOT_PUBLIC', `${name} is private or does not exist: sandboxes pull public images only.`);
    }
    if (response.status === 404) throw new SandboxImageRefused('IMAGE_NOT_FOUND', `${name} has no ${url.pathname.split('/').pop()} on ${this.ref.registry}.`);
    if (response.status === 429 || response.status >= 500) throw new RegistryUnavailable(`${this.ref.registry} answered ${response.status}`);
    throw new SandboxImageRefused('IMAGE_NOT_FOUND', `${this.ref.registry} answered ${response.status} for ${name}.`);
  }

  private async follow(start: URL, headers: Record<string, string>, maxBytes: number): Promise<RegistryResponse> {
    let url = start;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      // The token is the registry's: it never goes to the host a blob is redirected to.
      const sameHost = url.host === start.host;
      const sent = { ...headers, ...(this.token && sameHost ? { authorization: `Bearer ${this.token}` } : {}) };
      const response = await this.transport(url, sent, maxBytes);
      if (![301, 302, 303, 307, 308].includes(response.status)) return response;
      const location = response.headers.location;
      if (!location) throw new RegistryUnavailable(`${url.host} redirected nowhere`);
      url = new URL(location, url);
    }
    throw new RegistryUnavailable(`${start.host} redirected more than ${MAX_REDIRECTS} times`);
  }

  private async fetchToken(challenge: Record<string, string>): Promise<string> {
    const url = new URL(challenge.realm);
    if (challenge.service) url.searchParams.set('service', challenge.service);
    url.searchParams.set('scope', challenge.scope ?? `repository:${this.ref.repository}:pull`);
    const response = await this.transport(url, {}, TOKEN_MAX_BYTES);
    if (response.status === 429 || response.status >= 500) throw new RegistryUnavailable(`${url.host} answered ${response.status} for a token`);
    if (response.status !== 200) throw new SandboxImageRefused('IMAGE_NOT_PUBLIC', `${url.host} gives no anonymous token for ${this.ref.repository}.`);
    const body = parseJson<{ token?: unknown; access_token?: unknown }>(response.body, `the token from ${url.host}`);
    const token = typeof body.token === 'string' ? body.token : typeof body.access_token === 'string' ? body.access_token : '';
    if (!token) throw new SandboxImageRefused('IMAGE_NOT_PUBLIC', `${url.host} gives no anonymous token for ${this.ref.repository}.`);
    return token;
  }
}
