import { createHash, createHmac } from 'node:crypto';
import { createReadStream } from 'node:fs';
import http, { type IncomingMessage } from 'node:http';
import https from 'node:https';
import type { Readable } from 'node:stream';
import {
  SHA256_NAME,
  assertRange,
  removeTempFile,
  type ByteRange,
  type FileStore,
  type S3DirectConfig,
  type S3FilesConfig,
  type StoredObject,
} from './file-store';

/**
 * An S3-compatible bucket as a file store (`ORBIT_DRIVE_BACKEND=s3`, docs/drive-design.md §2.10):
 * `files/<sha256[0:2]>/<sha256>`, addressed path-style (`<endpoint>/<bucket>/<key>`), which AWS S3, MinIO,
 * Ceph, R2 and the other S3-compatible services all answer.
 *
 * Four requests and a signature, on node:http and node:crypto, rather than an S3 SDK: the AWS SDK brings
 * dozens of packages for what is here HEAD, PUT, GET and DELETE of one object, and the smaller signing libraries
 * sign `fetch` requests, whose streamed bodies cannot carry the Content-Length a PUT needs. The signing is
 * held to AWS's published examples (s3-file-store.spec.ts) and the store to a real S3-compatible server
 * (files.pg.spec.ts).
 *
 * Direct chunk transfer (docs/drive-direct-s3-transfer-design.md) has a writer PUT a chunk through a presigned URL
 * (S3DirectSigner): to the chunk's own name when nothing is there, where a confirm looks at it with `headFile`, or to a
 * key under the `incoming/` prefix, which a confirm copies under its sha256 (`headIncoming`, `copyIncoming` and
 * `removeIncoming` are that confirm's three requests).
 */
export class S3FileStore implements FileStore {
  readonly storage = 's3' as const;
  private readonly endpoint: URL;

  constructor(
    private readonly config: S3FilesConfig,
    private readonly now: () => Date = () => new Date(),
    private readonly readTimeoutMs: number = S3_READ_TIMEOUT_MS,
  ) {
    this.endpoint = new URL(config.endpoint);
  }

  keyOf(sha256: string): string {
    return `files/${sha256.slice(0, 2)}/${sha256}`;
  }

  async has(sha256: string): Promise<boolean> {
    const response = await this.send('HEAD', this.keyOf(sha256));
    response.resume();
    if (response.statusCode === 200) return true;
    if (response.statusCode === 404) return false;
    throw new Error(`S3 HEAD ${this.keyOf(sha256)} answered ${response.statusCode}`);
  }

  async put(sha256: string, tempPath: string, sizeBytes: number): Promise<void> {
    const body = createReadStream(tempPath);
    try {
      // The payload's sha256 is the one signed, so the service checks the bytes it receives against it
      // and refuses a body that arrives changed.
      const response = await this.send('PUT', this.keyOf(sha256), { body, sizeBytes, sha256 });
      if (response.statusCode !== 200) throw await failure(response, 'PUT', this.keyOf(sha256));
      response.resume();
    } catch (error) {
      // A service that refuses need not read the rest of the body. Only then: one that keeps it has answered with the
      // body's last read still to come, and that read is what ends the request and frees the connection.
      body.destroy();
      throw error;
    } finally {
      await removeTempFile(tempPath);
    }
  }

  async open(sha256: string, range?: ByteRange): Promise<Readable | null> {
    if (range) assertRange(range);
    const response = await this.send('GET', this.keyOf(sha256), undefined, range ? { range: `bytes=${range.start}-${range.end}` } : {});
    if (response.statusCode === (range ? 206 : 200)) return response;
    if (response.statusCode === 404) {
      response.resume();
      return null;
    }
    if (range && response.statusCode === 416) {
      response.resume();
      throw new RangeError(`the range ${range.start}-${range.end} starts past the end of ${this.keyOf(sha256)}`);
    }
    throw await failure(response, 'GET', this.keyOf(sha256));
  }

  async remove(sha256: string): Promise<void> {
    const response = await this.send('DELETE', this.keyOf(sha256));
    // 204 whether or not the object was there, on AWS S3; a 404 from a service that says so is the same answer.
    if (response.statusCode !== 204 && response.statusCode !== 200 && response.statusCode !== 404) {
      throw await failure(response, 'DELETE', this.keyOf(sha256));
    }
    response.resume();
  }

  /**
   * What the bucket holds at `key` under `incoming/`: its length, its ETag, and the sha256 the service itself computed
   * and kept when the PUT named one (`x-amz-checksum-mode: ENABLED`), in hex. Null when there is no such object; no
   * `checksumSha256` when the service kept none, which is what a service that never checked the body answers.
   */
  async headIncoming(key: string): Promise<DirectObject | null> {
    assertIncomingKey(key);
    return this.headDirect(key);
  }

  /**
   * The same of the object at `sha256`'s own name, where a direct PUT of bytes nobody keeps yet goes, with the grant
   * that PUT signed as the object's metadata (`grant`; none on an object the store's own `put` or a copy wrote).
   */
  async headFile(sha256: string): Promise<DirectObject | null> {
    return this.headDirect(this.keyOf(sha256));
  }

  private async headDirect(key: string): Promise<DirectObject | null> {
    const response = await this.send('HEAD', key, undefined, { 'x-amz-checksum-mode': 'ENABLED' });
    response.resume();
    if (response.statusCode === 404) return null;
    if (response.statusCode !== 200) throw new Error(`S3 HEAD ${key} answered ${response.statusCode}`);
    const checksum = String(response.headers['x-amz-checksum-sha256'] ?? '');
    const decoded = /^[A-Za-z0-9+/]{43}=$/.test(checksum) ? Buffer.from(checksum, 'base64').toString('hex') : '';
    const grant = response.headers[DIRECT_GRANT_HEADER];
    return {
      sizeBytes: Number(response.headers['content-length'] ?? NaN),
      etag: String(response.headers.etag ?? ''),
      ...(decoded.length === 64 ? { checksumSha256: decoded } : {}),
      ...(typeof grant === 'string' && grant ? { grant } : {}),
    };
  }

  /**
   * The bytes of the `incoming/` object `key`, read with the store's own key, the bucket owner's; null when there is no
   * such object. The integrity probe reads what a direct URL wrote this way, as the door's reads do (design §4.1).
   */
  async readIncoming(key: string): Promise<Buffer | null> {
    assertIncomingKey(key);
    const response = await this.send('GET', key);
    if (response.statusCode === 404) {
      response.resume();
      return null;
    }
    if (response.statusCode !== 200) throw await failure(response, 'GET', key);
    const chunks: Buffer[] = [];
    for await (const chunk of response) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks);
  }

  /**
   * Copy the `incoming/` object `key` to the name `sha256`, inside the service: no byte passes through here. Only the
   * object whose ETag is `etag` is copied, so one replaced since it was looked at is refused rather than kept.
   */
  async copyIncoming(key: string, etag: string, sha256: string): Promise<void> {
    assertIncomingKey(key);
    const response = await this.send('PUT', this.keyOf(sha256), undefined, {
      'x-amz-copy-source': this.copySourceOf(key),
      'x-amz-copy-source-if-match': etag,
      // Without it node sends a bodiless PUT chunked, which a service may refuse.
      'content-length': '0',
    });
    if (response.statusCode !== 200) throw await failure(response, 'COPY', key);
    // CopyObject can answer 200 and then say in its body that the copy failed.
    let body = '';
    for await (const chunk of response) {
      if (body.length < 4096) body += String(chunk);
    }
    const code = /<Error>[\s\S]*?<Code>([^<]*)<\/Code>/.exec(body)?.[1];
    if (code) throw new Error(`S3 COPY ${key} answered 200 ${code}`);
  }

  /** `key` as `x-amz-copy-source` names an object of this bucket. */
  copySourceOf(key: string): string {
    return `/${[this.config.bucket, ...key.split('/')].map(sigV4Encode).join('/')}`;
  }

  /** Let the `incoming/` object `key` go. One already gone is no error. */
  async removeIncoming(key: string): Promise<void> {
    assertIncomingKey(key);
    const response = await this.send('DELETE', key);
    if (response.statusCode !== 204 && response.statusCode !== 200 && response.statusCode !== 404) {
      throw await failure(response, 'DELETE', key);
    }
    response.resume();
  }

  /** Every `files/<xx>/<sha256>` object in the bucket, a page of ListObjectsV2 at a time. */
  async *list(): AsyncIterable<StoredObject> {
    let token: string | undefined;
    do {
      const query: Record<string, string> = { 'list-type': '2', prefix: 'files/', 'max-keys': '1000' };
      if (token) query['continuation-token'] = token;
      const response = await this.send('GET', '', undefined, {}, query);
      if (response.statusCode !== 200) throw await failure(response, 'GET', 'files/ (list)');
      let body = '';
      for await (const chunk of response) body += String(chunk);
      for (const item of body.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
        const key = /<Key>([^<]*)<\/Key>/.exec(item[1]!)?.[1] ?? '';
        const name = key.split('/')[2];
        if (!name || key !== this.keyOf(name) || !SHA256_NAME.test(name)) continue;
        yield {
          sha256: name,
          sizeBytes: Number(/<Size>(\d+)<\/Size>/.exec(item[1]!)?.[1] ?? 0),
          modifiedAt: new Date(/<LastModified>([^<]*)<\/LastModified>/.exec(item[1]!)?.[1] ?? 0),
        };
      }
      token = /<IsTruncated>true<\/IsTruncated>/.test(body) ? /<NextContinuationToken>([^<]*)<\/NextContinuationToken>/.exec(body)?.[1] : undefined;
    } while (token);
  }

  /** One signed request; resolves with the response once its headers have arrived. */
  private send(
    method: 'HEAD' | 'GET' | 'PUT' | 'DELETE',
    key: string,
    upload?: { body: Readable; sizeBytes: number; sha256: string },
    extraHeaders: Record<string, string> = {},
    query: Record<string, string> = {},
  ): Promise<IncomingMessage> {
    const base = this.endpoint.pathname.replace(/\/+$/, '');
    const requestPath = `${base}/${[this.config.bucket, ...(key ? key.split('/') : [])].map(sigV4Encode).join('/')}`;
    const queryString = Object.entries(query)
      .map(([name, value]) => [sigV4Encode(name), sigV4Encode(value)] as const)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([name, value]) => `${name}=${value}`)
      .join('&');
    const amzDate = this.now().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    const payloadSha256 = upload?.sha256 ?? EMPTY_PAYLOAD_SHA256;
    const headers: Record<string, string> = {
      host: this.endpoint.host,
      'x-amz-content-sha256': payloadSha256,
      'x-amz-date': amzDate,
      ...extraHeaders,
      ...(upload ? { 'content-length': String(upload.sizeBytes), 'content-type': 'application/octet-stream' } : {}),
    };
    const authorization = sigV4Authorization(
      { method, path: requestPath, query: queryString, headers, payloadSha256 },
      { accessKeyId: this.config.accessKeyId, secretAccessKey: this.config.secretAccessKey, region: this.config.region, service: 's3' },
      amzDate,
    );
    const transport = this.endpoint.protocol === 'https:' ? https : http;
    return new Promise((resolve, reject) => {
      const request = transport.request(
        {
          hostname: this.endpoint.hostname,
          port: this.endpoint.port || undefined,
          method,
          path: queryString ? `${requestPath}?${queryString}` : requestPath,
          headers: { ...headers, authorization },
        },
        (response) => {
          // The send timeout covered reaching the service and sending to it. Once headers arrive, the body is read at
          // the pace of whoever it is going to (a client that leaves ends it via streamable()), bounded by an idle
          // window so a stalled bucket connection fails cleanly instead of hanging a download forever.
          request.setTimeout(0);
          if (!response.complete && this.readTimeoutMs > 0) {
            const socket = response.socket;
            const onActivity = () => timer.refresh();
            const clear = () => {
              clearTimeout(timer);
              socket?.off('data', onActivity);
            };
            const timer = setTimeout(() => {
              clear();
              if (!response.complete) response.destroy(new Error(`S3 ${method} ${key} body read timed out`));
            }, this.readTimeoutMs);
            socket?.on('data', onActivity);
            response.once('end', clear);
            response.once('close', clear);
          }
          resolve(response);
        },
      );
      request.on('error', (error) => {
        upload?.body.destroy();
        reject(error);
      });
      request.setTimeout(S3_SEND_TIMEOUT_MS, () => request.destroy(new Error(`S3 ${method} ${key} timed out`)));
      if (!upload) {
        request.end();
        return;
      }
      upload.body.on('error', (error) => request.destroy(error));
      // A body given up before its end leaves a request that can never finish, holding its connection.
      upload.body.once('close', () => {
        if (!upload.body.readableEnded) request.destroy();
      });
      upload.body.pipe(request);
    });
  }
}

/** An object a direct PUT wrote, under `incoming/` or at a content's name, as the service describes it. */
export interface DirectObject {
  sizeBytes: number;
  etag: string;
  /** The sha256 the service computed from the bytes it received, in hex; absent when it kept none. */
  checksumSha256?: string;
  /** The grant whose PUT created the object (`x-amz-meta-orbit-grant`); absent when its PUT signed none. */
  grant?: string;
}

/** Where a direct write of bytes that are already at their name arrives: one key per grant (design §3.1). */
export const INCOMING_PREFIX = 'incoming/';

/** The metadata a direct PUT to a content's name signs: the grant it was made with, which a HEAD returns. */
export const DIRECT_GRANT_HEADER = 'x-amz-meta-orbit-grant';

/** The canned ACL every direct PUT signs, so the bucket's owner can read what the signing user wrote (design §4.1). */
export const DIRECT_ACL = 'bucket-owner-full-control';

function assertIncomingKey(key: string): void {
  if (!/^incoming\/[A-Za-z0-9._-]+$/.test(key)) throw new Error(`not an incoming key: ${key}`);
}

/** A presigned PUT: the URL, and the headers the writer must send with it because the signature covers them. */
export interface PresignedPut {
  url: string;
  headers: Record<string, string>;
}

/**
 * Presigned URLs for one object each, at the endpoint a runner reaches the bucket by (ORBIT_DRIVE_S3_DIRECT_ENDPOINT):
 * the signature covers `host`, so it is that endpoint's host and port, exactly as the caller will send them.
 */
export class S3DirectSigner {
  private readonly endpoint: URL;
  private readonly credentials: SigV4Credentials;

  constructor(
    direct: S3DirectConfig,
    private readonly bucket: string,
    region: string,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.endpoint = new URL(direct.endpoint);
    this.credentials = { accessKeyId: direct.accessKeyId, secretAccessKey: direct.secretAccessKey, region, service: 's3' };
  }

  /**
   * A PUT of exactly `sizeBytes` bytes whose sha256 is `sha256`, to `key`. The checksum is signed together with
   * `x-amz-sdk-checksum-algorithm`: Ceph RGW checks and keeps a checksum only when that header names it, and stores a
   * changed body under a signed `x-amz-checksum-sha256` alone (design §4.1). Signed, neither can be left out or changed.
   *
   * With `createAs` the PUT can only create `key`: `If-None-Match: *` is signed, so the service refuses it, 412, when an
   * object is there, and leaves that object as it is. The object it creates carries `createAs` as its metadata
   * (DIRECT_GRANT_HEADER), signed too, which is how a confirm tells whose PUT wrote it (design §3.1).
   *
   * Every PUT signs `x-amz-acl: bucket-owner-full-control` (DIRECT_ACL). The signing user is not the bucket's owner
   * (design §9.5), and on Ceph RGW, which has no S3 Object Ownership, an object belongs to the user whose key wrote it:
   * without the grant the bucket's owner, whose key makes every other request of the store (the confirm's HEAD, the
   * door's reads, the sweep), is refused HEAD and GET on it (design §4.1).
   */
  presignPut(key: string, sizeBytes: number, sha256: string, expiresSeconds: number, createAs?: string): PresignedPut {
    const headers: Record<string, string> = {
      'x-amz-checksum-sha256': Buffer.from(sha256, 'hex').toString('base64'),
      'x-amz-sdk-checksum-algorithm': 'SHA256',
      'x-amz-acl': DIRECT_ACL,
      ...(createAs ? { 'if-none-match': '*', [DIRECT_GRANT_HEADER]: createAs } : {}),
    };
    return { url: this.presign('PUT', key, { ...headers, 'content-length': String(sizeBytes) }, expiresSeconds), headers };
  }

  /** A GET of `key`. `Range` is not signed, so the reader sends whichever it wants. */
  presignGet(key: string, expiresSeconds: number): string {
    return this.presign('GET', key, {}, expiresSeconds);
  }

  private presign(method: string, key: string, headers: Record<string, string>, expiresSeconds: number): string {
    const base = this.endpoint.pathname.replace(/\/+$/, '');
    const requestPath = `${base}/${[this.bucket, ...key.split('/')].map(sigV4Encode).join('/')}`;
    const amzDate = this.now().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    const query = sigV4PresignedQuery(
      { method, path: requestPath, headers: { host: this.endpoint.host, ...headers } },
      this.credentials,
      amzDate,
      expiresSeconds,
    );
    return `${this.endpoint.protocol}//${this.endpoint.host}${requestPath}?${query}`;
  }
}

/** How long a request may go without progress before it is given up, until the service answers. */
const S3_SEND_TIMEOUT_MS = 60_000;
/** How long an open response body may go with no bytes from the bucket before the read is failed. */
const S3_READ_TIMEOUT_MS = 60_000;

/** sha256 of no bytes: the payload hash of a request without a body. */
const EMPTY_PAYLOAD_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

/** Percent-encoding as Signature Version 4 spells it: everything but A–Z a–z 0–9 - . _ ~, one path segment at a time. */
export function sigV4Encode(segment: string): string {
  return encodeURIComponent(segment).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

export interface SigV4Request {
  method: string;
  /** The path exactly as it is sent, already encoded. */
  path: string;
  /** The query string, already encoded and sorted by name; none when empty or absent. */
  query?: string;
  /** Every header to sign, `host` among them. */
  headers: Record<string, string>;
  /** The payload's sha256 in hex, as `x-amz-content-sha256` states it. */
  payloadSha256: string;
}

export interface SigV4Credentials {
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  service: string;
}

/**
 * The signature of a Signature Version 4 request at `amzDate` (`YYYYMMDDTHHMMSSZ`), with the scope and the header
 * names it covers: the canonical request, the string to sign over its hash, and the key derived from the secret
 * through the date, region and service. `payload` is the canonical request's last line.
 */
function sigV4Sign(
  request: { method: string; path: string; query?: string; headers: Record<string, string> },
  payload: string,
  credentials: SigV4Credentials,
  amzDate: string,
): { signature: string; scope: string; signedHeaders: string } {
  const date = amzDate.slice(0, 8);
  const scope = sigV4Scope(credentials, amzDate);
  const headers = Object.entries(request.headers)
    .map(([name, value]) => [name.toLowerCase(), value.trim().replace(/\s+/g, ' ')] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const signedHeaders = headers.map(([name]) => name).join(';');
  const canonicalRequest = [
    request.method,
    request.path,
    request.query ?? '',
    ...headers.map(([name, value]) => `${name}:${value}`),
    '',
    signedHeaders,
    payload,
  ].join('\n');
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    scope,
    createHash('sha256').update(canonicalRequest).digest('hex'),
  ].join('\n');
  let key = createHmac('sha256', `AWS4${credentials.secretAccessKey}`).update(date).digest();
  for (const part of [credentials.region, credentials.service, 'aws4_request']) {
    key = createHmac('sha256', key).update(part).digest();
  }
  return { signature: createHmac('sha256', key).update(stringToSign).digest('hex'), scope, signedHeaders };
}

function sigV4Scope(credentials: SigV4Credentials, amzDate: string): string {
  return `${amzDate.slice(0, 8)}/${credentials.region}/${credentials.service}/aws4_request`;
}

/** The Authorization header of an AWS Signature Version 4 request signed at `amzDate` (`YYYYMMDDTHHMMSSZ`). */
export function sigV4Authorization(request: SigV4Request, credentials: SigV4Credentials, amzDate: string): string {
  const { signature, scope, signedHeaders } = sigV4Sign(request, request.payloadSha256, credentials, amzDate);
  return `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
}

export interface SigV4PresignRequest {
  method: string;
  /** The path exactly as it is sent, already encoded. */
  path: string;
  /** The request's own query parameters, not yet encoded; the `X-Amz-*` ones are added here. */
  query?: Record<string, string>;
  /** Every header the signature covers, `host` among them. Whoever uses the URL sends each with the value given. */
  headers: Record<string, string>;
  /** The canonical request's payload line: `UNSIGNED-PAYLOAD` unless given, as S3 presigned URLs are signed. */
  payload?: string;
}

/**
 * The query string of a presigned Signature Version 4 request: the request's own parameters and the `X-Amz-*` ones,
 * sorted and encoded as they were signed, with `X-Amz-Signature` last. Valid for `expiresSeconds` from `amzDate`. Where
 * a header-signed request states its signature in `Authorization`, this one carries the algorithm, credential, date,
 * lifetime and signed header names in the query, signs that query, and has no payload hash to state.
 */
export function sigV4PresignedQuery(
  request: SigV4PresignRequest,
  credentials: SigV4Credentials,
  amzDate: string,
  expiresSeconds: number,
): string {
  const signedHeaders = Object.keys(request.headers).map((name) => name.toLowerCase()).sort().join(';');
  const query = Object.entries({
    ...request.query,
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${credentials.accessKeyId}/${sigV4Scope(credentials, amzDate)}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(expiresSeconds),
    'X-Amz-SignedHeaders': signedHeaders,
  })
    .map(([name, value]) => [sigV4Encode(name), sigV4Encode(value)] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, value]) => `${name}=${value}`)
    .join('&');
  const { signature } = sigV4Sign(
    { method: request.method, path: request.path, query, headers: request.headers },
    request.payload ?? 'UNSIGNED-PAYLOAD',
    credentials,
    amzDate,
  );
  return `${query}&X-Amz-Signature=${signature}`;
}

/** An error naming what the service answered, with the code its XML body gives. */
async function failure(response: IncomingMessage, method: string, key: string): Promise<Error> {
  let body = '';
  for await (const chunk of response) {
    if (body.length < 4096) body += String(chunk);
  }
  const code = /<Code>([^<]*)<\/Code>/.exec(body)?.[1];
  return new Error(`S3 ${method} ${key} answered ${response.statusCode}${code ? ` ${code}` : ''}`);
}
