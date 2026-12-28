import { generateKeyPairSync } from 'node:crypto';
import http from 'node:http';
import http2 from 'node:http2';
import type { AddressInfo } from 'node:net';

/** Where a process that loads this file first (`env`) sends what is meant for Apple and Google. */
const APNS_ENV = 'ORBIT_SPEC_FAKE_APNS_URL';
const GOOGLE_ENV = 'ORBIT_SPEC_FAKE_GOOGLE_URL';

/** One notification as it arrived. */
export interface DevicePush {
  via: 'apns' | 'fcm';
  /** The device's token. */
  token: string;
  /** The body, as it was sent. */
  body: string;
  at: number;
}

/**
 * APNs and FCM for a spec that runs the production apiserver as a process of its own. Their addresses are fixed in the
 * product, so nothing there can be pointed here: `env` makes the apiserver load this file before anything else, which then
 * sends its connections to api.push.apple.com and its requests to googleapis.com to these fakes. Both take everything.
 */
export class FakeDevicePush {
  readonly pushes: DevicePush[] = [];
  private readonly sessions = new Set<http2.ServerHttp2Session>();
  private readonly apns = http2.createServer();
  private readonly google = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      const sent = req.url?.endsWith('/messages:send');
      if (sent) this.pushes.push({ via: 'fcm', token: (JSON.parse(body) as { message: { token: string } }).message.token, body, at: Date.now() });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(sent ? { name: 'projects/fake/messages/1' } : { access_token: 'fake-google-token', expires_in: 3600 }));
    });
  });

  constructor() {
    this.apns.on('session', (session) => {
      this.sessions.add(session);
      session.on('close', () => this.sessions.delete(session));
    });
    this.apns.on('stream', (stream: http2.ServerHttp2Stream, headers: http2.IncomingHttpHeaders) => {
      let body = '';
      stream.on('data', (chunk) => { body += chunk; });
      stream.on('end', () => {
        this.pushes.push({ via: 'apns', token: String(headers[':path']).split('/').pop()!, body, at: Date.now() });
        stream.respond({ ':status': 200 });
        stream.end();
      });
    });
  }

  /** Listen, and answer the environment of an apiserver whose APNs and FCM these are. */
  async start(): Promise<NodeJS.ProcessEnv> {
    for (const server of [this.apns, this.google]) await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const at = (server: { address(): unknown }) => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const pem = { type: 'pkcs8', format: 'pem' } as const;
    const base64 = (key: string | Buffer) => Buffer.from(key).toString('base64');
    return {
      NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --require ${__filename}`.trim(),
      [APNS_ENV]: at(this.apns),
      [GOOGLE_ENV]: at(this.google),
      APNS_TEAM_ID: 'fake-team',
      APNS_KEY_ID: 'fake-key',
      APNS_KEY: base64(generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export(pem)),
      FCM_PROJECT_ID: 'fake',
      FCM_CLIENT_EMAIL: 'fake@fake.invalid',
      FCM_PRIVATE_KEY: base64(generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export(pem)),
    };
  }

  async stop(): Promise<void> {
    for (const session of this.sessions) session.destroy();
    this.google.closeAllConnections();
    await Promise.all([this.apns, this.google].map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  }
}

const { [APNS_ENV]: apnsUrl, [GOOGLE_ENV]: googleUrl } = process.env;
if (apnsUrl && googleUrl) {
  const connect = http2.connect;
  http2.connect = ((authority: string | URL, ...rest: unknown[]) =>
    (connect as (...args: unknown[]) => http2.ClientHttp2Session)(/\.push\.apple\.com$/.test(new URL(authority).hostname) ? apnsUrl : authority, ...rest)) as typeof http2.connect;
  const real = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    return real(url.hostname.endsWith('.googleapis.com') ? new URL(url.pathname, googleUrl) : input, init);
  };
}
