import { Resolver } from 'node:dns/promises';

import {
  detectDnsProvider,
  isCloudflareIp,
  splitDomainHost,
  type DetectedDnsProvider,
} from './service-domain-host';

export type DnsRecordQueryResult<T> =
  | { status: 'OK'; values: T[] }
  | { status: 'NOT_FOUND' }
  | { status: 'ERROR'; code: string };

export interface CaaRecord {
  critical: number;
  issue?: string;
  issuewild?: string;
  iodef?: string;
}

/** Injectable authoritative DNS lookup interface so tests never touch public DNS. */
export interface ServiceDomainDnsResolver {
  /** Authoritative NS hostnames for `apex`, plus their resolved IPs if available. */
  resolveZoneNs(apex: string): Promise<DnsRecordQueryResult<string>>;
  /** Queries the zone's authoritative name servers directly (never a stale recursive cache). */
  queryAuthoritative(apex: string, nameservers: readonly string[]): Promise<{
    cname(host: string): Promise<DnsRecordQueryResult<string>>;
    a(host: string): Promise<DnsRecordQueryResult<string>>;
    aaaa(host: string): Promise<DnsRecordQueryResult<string>>;
    txt(host: string): Promise<DnsRecordQueryResult<string>>;
    caa(host: string): Promise<DnsRecordQueryResult<CaaRecord>>;
  } | null>;
}

const DNS_TIMEOUT_MS = 5_000;
const NEGATIVE_DNS_CODES = new Set(['ENODATA', 'ENOTFOUND']);

function classifyDnsError(err: unknown): { status: 'NOT_FOUND' } | { status: 'ERROR'; code: string } {
  const code = typeof (err as { code?: unknown })?.code === 'string'
    ? (err as { code: string }).code
    : 'UNKNOWN';
  if (NEGATIVE_DNS_CODES.has(code)) return { status: 'NOT_FOUND' };
  return { status: 'ERROR', code };
}

async function runQuery<T>(fn: () => Promise<T[]>): Promise<DnsRecordQueryResult<T>> {
  try {
    const values = await fn();
    if (!values || values.length === 0) return { status: 'NOT_FOUND' };
    return { status: 'OK', values };
  } catch (err) {
    return classifyDnsError(err);
  }
}

/** Real DNS resolver that discovers the zone's NS records and queries those authoritative servers directly. */
export class AuthoritativeServiceDomainDnsResolver implements ServiceDomainDnsResolver {
  async resolveZoneNs(apex: string): Promise<DnsRecordQueryResult<string>> {
    const system = new Resolver({ timeout: DNS_TIMEOUT_MS, tries: 1 });
    // Walk up from apex if needed, though apex is normally the zone cut.
    return runQuery(() => system.resolveNs(apex));
  }

  async queryAuthoritative(_apex: string, nameservers: readonly string[]) {
    const system = new Resolver({ timeout: DNS_TIMEOUT_MS, tries: 1 });
    const ips: string[] = [];
    for (const ns of nameservers.slice(0, 4)) {
      const clean = ns.replace(/\.+$/, '');
      const v4 = await runQuery(() => system.resolve4(clean));
      if (v4.status === 'OK') ips.push(...v4.values);
    }
    if (ips.length === 0) return null;
    const auth = new Resolver({ timeout: DNS_TIMEOUT_MS, tries: 1 });
    auth.setServers(ips.slice(0, 4));
    return {
      cname: (host: string) => runQuery(() => auth.resolveCname(host)),
      a: (host: string) => runQuery(() => auth.resolve4(host)),
      aaaa: (host: string) => runQuery(() => auth.resolve6(host)),
      txt: (host: string) => runQuery(async () => (await auth.resolveTxt(host)).map((chunks) => chunks.join(''))),
      caa: (host: string) => runQuery(async () => (await auth.resolveCaa(host)) as CaaRecord[]),
    };
  }
}

/** Every DNS diagnosis cause from docs/app-domains-design.md §4.2, §4.8, §4.9. */
export type ServiceDomainDnsCause =
  | 'NS_ERROR'
  | 'NO_WORKING_DNS'
  | 'NO_RECORD'
  | 'WRONG_CNAME'
  | 'CONFLICTING_A_AAAA'
  | 'CLOUDFLARE_PROXY_ON'
  | 'DOUBLED_NAME'
  | 'CAA_FORBIDDEN'
  | 'MISSING_TXT'
  | 'WRONG_TXT'
  | 'MULTIPLE_TXT'
  | 'TXT_BEHIND_CNAME'
  | 'EXTRA_A_AAAA'
  | 'DNS_MOVED_PROVIDER'
  | 'ENTRY_UNAVAILABLE';

export interface ServiceDomainDnsInspection {
  /** True when the required DNS proof + routing + CAA records all pass. */
  ok: boolean;
  /** True when a name server failed to answer; NEVER treated as a DNS change (§4.2). */
  transientError: boolean;
  /** Path determined by the records found ('cloudflare' or 'entry'), or null if not yet valid. */
  via: 'cloudflare' | 'entry' | null;
  /** Per-record ticks (§4.8). */
  routingVerified: boolean;
  txtVerified: boolean;
  cause: ServiceDomainDnsCause | null;
  message: string | null;
  nameservers: string[];
  dnsProvider: DetectedDnsProvider | null;
  records?: string[];
  extraRecordsToDelete?: string[];
  caaAllowed?: string[];
  caaAdd?: string[];
}

export interface InspectServiceDomainDnsInput {
  host: string;
  /** The app's own Orbit address in `orbitd.app` form, e.g. `p-3000-….orbitd.app`. */
  expectedTarget: string;
  /** Expected value after `orbit-app=` in `_orbit.<apex>` TXT record for bare domains. */
  expectedTxtToken: string;
  /** Orbit entry IPv4 address for bare domains outside Cloudflare, or null if entry is not configured. */
  entryIp: string | null;
  /** True when the domain is already Live on Cloudflare (so orange-cloud proxy after Live stays harmless per §6.3). */
  currentlyLiveOnCloudflare: boolean;
  /** Current active path of the domain row, if any (used to detect provider moves in §4.8). */
  currentVia: 'cloudflare' | 'entry' | null;
}

const CLOUDFLARE_CAA_ISSUERS = new Set([
  'letsencrypt.org',
  'pki.goog',
  'digicert.com',
  'sectigo.com',
  'ssl.com',
]);

const ENTRY_CAA_ISSUERS = new Set(['letsencrypt.org']);

function normalizeDnsTarget(raw: string): string {
  return raw.trim().toLowerCase().replace(/\.+$/, '');
}

/**
 * Evaluates CAA records walking from `host` up to `apex` per RFC 8659.
 * Returns null if issuance is allowed, `{ transient: true }` on NS error, or `{ caaDomain, allowed, add }` if forbidden.
 */
async function checkCaa(
  auth: NonNullable<Awaited<ReturnType<ServiceDomainDnsResolver['queryAuthoritative']>>>,
  host: string,
  apex: string,
  via: 'cloudflare' | 'entry',
): Promise<{ transient: true } | { transient: false; caaDomain: string; allowed: string[]; add: string[] } | null> {
  const names: string[] = [];
  let cursor = host;
  while (true) {
    names.push(cursor);
    if (cursor === apex || !cursor.includes('.')) break;
    cursor = cursor.slice(cursor.indexOf('.') + 1);
  }
  const accepted = via === 'entry' ? ENTRY_CAA_ISSUERS : CLOUDFLARE_CAA_ISSUERS;
  for (const name of names) {
    const res = await auth.caa(name);
    if (res.status === 'ERROR') return { transient: true };
    if (res.status === 'NOT_FOUND') continue;
    const issueRecords = res.values.filter((r) => typeof r.issue === 'string');
    if (issueRecords.length === 0) {
      // Only iodef / issuewild at this label; keep checking? RFC 8659 says any CAA RRset at this label stops the walk,
      // and with no `issue` tag present, issuance is permitted!
      return null;
    }
    const issuers = issueRecords
      .map((r) => r.issue!.split(';', 1)[0]!.trim().toLowerCase())
      .filter((issuer) => issuer !== '' && issuer !== ';');
    if (issuers.some((issuer) => accepted.has(issuer))) return null;
    const allowed = [...new Set(issuers)];
    const add = via === 'entry' ? ['letsencrypt.org'] : ['letsencrypt.org', 'pki.goog'];
    return { transient: false, caaDomain: name, allowed, add };
  }
  return null;
}

function caaForbiddenMessage(caaDomain: string, allowed: readonly string[], add: readonly string[]): string {
  const onlyFrom = allowed.length > 0 ? allowed.join(', ') : 'no certificate authority';
  const addText = add.join(' or ');
  return `${caaDomain} allows certificates only from ${onlyFrom}. Add ${addText}.`;
}

/**
 * Performs an authoritative DNS inspection of a custom domain against docs/app-domains-design.md §4.2 and §4.8.
 */
export async function inspectServiceDomainDns(
  resolver: ServiceDomainDnsResolver,
  input: InspectServiceDomainDnsInput,
): Promise<ServiceDomainDnsInspection> {
  const { host, apex, prefix, isBare } = splitDomainHost(input.host);
  const expectedTarget = normalizeDnsTarget(input.expectedTarget);

  const nsRes = await resolver.resolveZoneNs(apex);
  if (nsRes.status === 'ERROR') {
    return transientFailure([], null, `Could not reach name servers for ${apex} (${nsRes.code}).`);
  }
  if (nsRes.status === 'NOT_FOUND' || nsRes.values.length === 0) {
    return {
      ok: false,
      transientError: false,
      via: null,
      routingVerified: false,
      txtVerified: false,
      cause: 'NO_WORKING_DNS',
      message: `${apex} has no working DNS yet. Set its name servers where you bought it first.`,
      nameservers: [],
      dnsProvider: null,
    };
  }
  const nameservers = nsRes.values.map(normalizeDnsTarget);
  const dnsProvider = detectDnsProvider(nameservers);
  const auth = await resolver.queryAuthoritative(apex, nameservers);
  if (!auth) {
    return transientFailure(nameservers, dnsProvider, `Name servers for ${apex} did not answer.`);
  }

  if (!isBare) {
    return inspectPrefixedHost(auth, {
      host, apex, prefix, expectedTarget,
      currentlyLiveOnCloudflare: input.currentlyLiveOnCloudflare,
      nameservers, dnsProvider,
    });
  }
  return inspectBareHost(auth, {
    host, apex, expectedTarget,
    expectedTxtToken: input.expectedTxtToken.toLowerCase(),
    entryIp: input.entryIp,
    currentVia: input.currentVia,
    nameservers, dnsProvider,
  });
}

function transientFailure(
  nameservers: string[],
  dnsProvider: DetectedDnsProvider | null,
  message: string,
): ServiceDomainDnsInspection {
  return {
    ok: false,
    transientError: true,
    via: null,
    routingVerified: false,
    txtVerified: false,
    cause: 'NS_ERROR',
    message,
    nameservers,
    dnsProvider,
  };
}

async function inspectPrefixedHost(
  auth: NonNullable<Awaited<ReturnType<ServiceDomainDnsResolver['queryAuthoritative']>>>,
  ctx: {
    host: string;
    apex: string;
    prefix: string;
    expectedTarget: string;
    currentlyLiveOnCloudflare: boolean;
    nameservers: string[];
    dnsProvider: DetectedDnsProvider | null;
  },
): Promise<ServiceDomainDnsInspection> {
  const { host, apex, prefix, expectedTarget, currentlyLiveOnCloudflare, nameservers, dnsProvider } = ctx;
  const cnameRes = await auth.cname(host);
  if (cnameRes.status === 'ERROR') {
    return transientFailure(nameservers, dnsProvider, `Name server failed while checking CNAME for ${host}.`);
  }

  if (cnameRes.status === 'OK') {
    const first = normalizeDnsTarget(cnameRes.values[0]!);
    // Direct CNAME only; a CNAME chain (or a CNAME pointing anywhere else) is refused (§6.2, §10).
    if (cnameRes.values.length === 1 && first === expectedTarget) {
      const caa = await checkCaa(auth, host, apex, 'cloudflare');
      if (caa?.transient) {
        return transientFailure(nameservers, dnsProvider, `Name server failed while checking CAA for ${host}.`);
      }
      if (caa) {
        return {
          ok: false,
          transientError: false,
          via: null,
          routingVerified: true,
          txtVerified: true,
          cause: 'CAA_FORBIDDEN',
          message: caaForbiddenMessage(caa.caaDomain, caa.allowed, caa.add),
          nameservers,
          dnsProvider,
          caaAllowed: caa.allowed,
          caaAdd: caa.add,
        };
      }
      return {
        ok: true,
        transientError: false,
        via: 'cloudflare',
        routingVerified: true,
        txtVerified: true,
        cause: null,
        message: null,
        nameservers,
        dnsProvider,
        records: [first],
      };
    }
    return {
      ok: false,
      transientError: false,
      via: null,
      routingVerified: false,
      txtVerified: true,
      cause: 'WRONG_CNAME',
      message: `It points to ${first}. Change it to ${expectedTarget}.`,
      nameservers,
      dnsProvider,
      records: [first],
    };
  }

  // No CNAME on `host`. Inspect A and AAAA records.
  const [aRes, aaaaRes] = await Promise.all([auth.a(host), auth.aaaa(host)]);
  if (aRes.status === 'ERROR' || aaaaRes.status === 'ERROR') {
    return transientFailure(nameservers, dnsProvider, `Name server failed while checking A/AAAA for ${host}.`);
  }
  const aRecords = aRes.status === 'OK' ? aRes.values : [];
  const aaaaRecords = aaaaRes.status === 'OK' ? aaaaRes.values : [];
  const allIps = [...aRecords, ...aaaaRecords];

  if (allIps.length > 0) {
    if (allIps.every(isCloudflareIp)) {
      // §6.3: If the owner turned on Cloudflare's proxy AFTER the domain went Live, the CNAME is hidden
      // and Cloudflare's addresses appear instead; keep it valid (the HTTPS probe verifies it still serves this app).
      if (currentlyLiveOnCloudflare) {
        return {
          ok: true,
          transientError: false,
          via: 'cloudflare',
          routingVerified: true,
          txtVerified: true,
          cause: null,
          message: null,
          nameservers,
          dnsProvider,
          records: allIps,
        };
      }
      return {
        ok: false,
        transientError: false,
        via: null,
        routingVerified: false,
        txtVerified: true,
        cause: 'CLOUDFLARE_PROXY_ON',
        message: 'The Cloudflare proxy is on. Set the record to DNS only (grey cloud).',
        nameservers,
        dnsProvider,
        records: allIps,
      };
    }
    const recordType = aRecords.length > 0 ? 'A' : 'AAAA';
    return {
      ok: false,
      transientError: false,
      via: null,
      routingVerified: false,
      txtVerified: true,
      cause: 'CONFLICTING_A_AAAA',
      message: `${host} points to ${allIps[0]}. Delete that ${recordType} record, then add the CNAME.`,
      nameservers,
      dnsProvider,
      records: allIps,
    };
  }

  // Check if the owner entered the full name and their provider doubled the apex: `app.example.com.example.com`.
  const doubledHost = `${host}.${apex}`;
  const doubledRes = await auth.cname(doubledHost);
  if (doubledRes.status === 'OK') {
    return {
      ok: false,
      transientError: false,
      via: null,
      routingVerified: false,
      txtVerified: true,
      cause: 'DOUBLED_NAME',
      message: `The name was entered twice. Enter only ${prefix}.`,
      nameservers,
      dnsProvider,
      records: doubledRes.values.map(normalizeDnsTarget),
    };
  }

  return {
    ok: false,
    transientError: false,
    via: null,
    routingVerified: false,
    txtVerified: true,
    cause: 'NO_RECORD',
    message: `No record found for ${host} yet.`,
    nameservers,
    dnsProvider,
  };
}

async function inspectBareHost(
  auth: NonNullable<Awaited<ReturnType<ServiceDomainDnsResolver['queryAuthoritative']>>>,
  ctx: {
    host: string;
    apex: string;
    expectedTarget: string;
    expectedTxtToken: string;
    entryIp: string | null;
    currentVia: 'cloudflare' | 'entry' | null;
    nameservers: string[];
    dnsProvider: DetectedDnsProvider | null;
  },
): Promise<ServiceDomainDnsInspection> {
  const { host, apex, expectedTarget, expectedTxtToken, entryIp, currentVia, nameservers, dnsProvider } = ctx;
  const txtHost = `_orbit.${host}`;

  const [txtCnameRes, txtRes, cnameRes, aRes, aaaaRes] = await Promise.all([
    auth.cname(txtHost),
    auth.txt(txtHost),
    auth.cname(host),
    auth.a(host),
    auth.aaaa(host),
  ]);
  if (
    txtCnameRes.status === 'ERROR'
    || txtRes.status === 'ERROR'
    || cnameRes.status === 'ERROR'
    || aRes.status === 'ERROR'
    || aaaaRes.status === 'ERROR'
  ) {
    return transientFailure(nameservers, dnsProvider, `Name server failed while checking records for ${host}.`);
  }

  // 1. Evaluate `_orbit.<apex>` TXT proof (§4.8).
  let txtVerified = false;
  let txtCause: ServiceDomainDnsCause | null = null;
  let txtMessage: string | null = null;
  let txtFoundRecords: string[] | undefined;

  if (txtCnameRes.status === 'OK') {
    txtCause = 'TXT_BEHIND_CNAME';
    txtMessage = `${txtHost} uses a CNAME. Delete it and add a TXT record directly on _orbit.`;
    txtFoundRecords = txtCnameRes.values.map(normalizeDnsTarget);
  } else {
    const txtValues = txtRes.status === 'OK' ? txtRes.values : [];
    const appTokens = txtValues
      .map((v) => v.trim())
      .filter((v) => /^orbit-app=/i.test(v))
      .map((v) => v.slice('orbit-app='.length).trim().toLowerCase());
    if (appTokens.length === 0) {
      txtCause = 'MISSING_TXT';
      txtMessage = `No TXT record found at ${txtHost} yet. Add a TXT record on _orbit with value orbit-app=${expectedTxtToken}.`;
    } else if (appTokens.length > 1) {
      txtCause = 'MULTIPLE_TXT';
      txtMessage = `${txtHost} has ${appTokens.length} orbit-app= TXT records. Delete the extra ones so only orbit-app=${expectedTxtToken} remains.`;
      txtFoundRecords = appTokens.map((t) => `orbit-app=${t}`);
    } else if (appTokens[0] !== expectedTxtToken) {
      txtCause = 'WRONG_TXT';
      txtMessage = `${txtHost} has orbit-app=${appTokens[0]}. Change it to orbit-app=${expectedTxtToken}.`;
      txtFoundRecords = [`orbit-app=${appTokens[0]}`];
    } else {
      txtVerified = true;
    }
  }

  // 2. Evaluate routing record on `host` (§4.8).
  // The records found decide which path (`via`) the name takes; the name servers decide only which steps are shown.
  const aRecords = aRes.status === 'OK' ? aRes.values : [];
  const aaaaRecords = aaaaRes.status === 'OK' ? aaaaRes.values : [];
  const allIps = [...aRecords, ...aaaaRecords];
  const isCloudflareDns = dnsProvider?.id === 'cloudflare';

  let routingVerified = false;
  let detectedVia: 'cloudflare' | 'entry' | null = null;
  let routingCause: ServiceDomainDnsCause | null = null;
  let routingMessage: string | null = null;
  let extraRecordsToDelete: string[] | undefined;

  if (entryIp && aRecords.includes(entryIp)) {
    const extras = [...aRecords.filter((ip) => ip !== entryIp), ...aaaaRecords];
    if (extras.length === 0) {
      // Exact match to entry IP, no other A or AAAA (works even if DNS is at Cloudflare per §4.8!).
      routingVerified = true;
      detectedVia = 'entry';
    } else {
      routingCause = 'EXTRA_A_AAAA';
      extraRecordsToDelete = extras;
      routingMessage = `${host} also has other records (${extras.join(', ')}). Delete them so only the A record to ${entryIp} remains. Leave mail (MX) records alone.`;
    }
  } else if (isCloudflareDns) {
    const directCname = cnameRes.status === 'OK' && cnameRes.values.length === 1
      && normalizeDnsTarget(cnameRes.values[0]!) === expectedTarget;
    if (directCname || (allIps.length > 0 && allIps.every(isCloudflareIp))) {
      routingVerified = true;
      detectedVia = 'cloudflare';
    } else if (currentVia === 'entry' && allIps.length > 0) {
      routingCause = 'DNS_MOVED_PROVIDER';
      extraRecordsToDelete = allIps;
      routingMessage = `${host}'s DNS moved to Cloudflare. Replace the A record with this CNAME to ${expectedTarget}. Leave mail (MX) records alone.`;
    } else if (allIps.length > 0) {
      routingCause = 'CONFLICTING_A_AAAA';
      extraRecordsToDelete = allIps;
      routingMessage = `${host} points to ${allIps.join(', ')}. Delete ${allIps.length === 1 ? 'that record' : 'those records'}, then add the CNAME to ${expectedTarget}. Leave mail (MX) records alone.`;
    } else if (cnameRes.status === 'OK') {
      const target = normalizeDnsTarget(cnameRes.values[0]!);
      routingCause = 'WRONG_CNAME';
      routingMessage = `It points to ${target}. Change it to ${expectedTarget}.`;
    } else {
      routingCause = 'NO_RECORD';
      routingMessage = `No CNAME record found for ${host} yet.`;
    }
  } else {
    // DNS is NOT at Cloudflare.
    if (currentVia === 'cloudflare') {
      routingCause = 'DNS_MOVED_PROVIDER';
      const providerLabel = dnsProvider?.name ?? 'another provider';
      extraRecordsToDelete = allIps.length > 0 ? allIps : undefined;
      routingMessage = entryIp
        ? `${host}'s DNS moved to ${providerLabel}. Replace the CNAME with an A record to ${entryIp}. Leave mail (MX) records alone.`
        : `${host}'s DNS moved to ${providerLabel}. Move DNS back to Cloudflare or use a prefixed domain such as www.${host}.`;
    } else if (!entryIp) {
      routingCause = 'ENTRY_UNAVAILABLE';
      routingMessage = `Bare domains with DNS outside Cloudflare are not enabled on this server. Use Cloudflare DNS or add a prefix such as www.${host}.`;
    } else if (allIps.length > 0) {
      routingCause = 'CONFLICTING_A_AAAA';
      extraRecordsToDelete = allIps;
      routingMessage = `${host} points to ${allIps.join(', ')}. Delete ${allIps.length === 1 ? 'that record' : 'those records'} and add an A record to ${entryIp}. Leave mail (MX) records alone.`;
    } else {
      routingCause = 'NO_RECORD';
      routingMessage = `No A record found for ${host} yet. Add an A record to ${entryIp}.`;
    }
  }

  // 3. If both routing and TXT are verified, check CAA for the selected path (§4.2, §6.5).
  if (routingVerified && txtVerified && detectedVia) {
    const caa = await checkCaa(auth, host, apex, detectedVia);
    if (caa?.transient) {
      return transientFailure(nameservers, dnsProvider, `Name server failed while checking CAA for ${host}.`);
    }
    if (caa) {
      return {
        ok: false,
        transientError: false,
        via: null,
        routingVerified: true,
        txtVerified: true,
        cause: 'CAA_FORBIDDEN',
        message: caaForbiddenMessage(caa.caaDomain, caa.allowed, caa.add),
        nameservers,
        dnsProvider,
        caaAllowed: caa.allowed,
        caaAdd: caa.add,
      };
    }
    return {
      ok: true,
      transientError: false,
      via: detectedVia,
      routingVerified: true,
      txtVerified: true,
      cause: null,
      message: null,
      nameservers,
      dnsProvider,
      records: allIps.length > 0 ? allIps : (cnameRes.status === 'OK' ? cnameRes.values.map(normalizeDnsTarget) : []),
    };
  }

  // Pick the most actionable error to show first: provider move / extra A/AAAA / TXT conflicts / missing record.
  const cause = (routingCause && routingCause !== 'NO_RECORD')
    ? routingCause
    : (txtCause ?? routingCause ?? 'NO_RECORD');
  const message = (routingCause && routingCause !== 'NO_RECORD')
    ? routingMessage
    : (txtMessage ?? routingMessage ?? `No records found for ${host} yet.`);

  return {
    ok: false,
    transientError: false,
    via: null,
    routingVerified,
    txtVerified,
    cause,
    message,
    nameservers,
    dnsProvider,
    ...(allIps.length > 0 ? { records: allIps } : txtFoundRecords ? { records: txtFoundRecords } : {}),
    ...(extraRecordsToDelete ? { extraRecordsToDelete } : {}),
  };
}
