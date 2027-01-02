import assert from 'node:assert/strict';
import { test } from 'node:test';

import { serviceDomainConfig, SERVICE_DOMAIN_ENV } from './service-domain-config';
import {
  inspectServiceDomainDns,
  type CaaRecord,
  type DnsRecordQueryResult,
  type ServiceDomainDnsResolver,
} from './service-domain-dns';
import {
  detectDnsProvider,
  findServiceAddressVariables,
  isCloudflareIp,
  isPublicIp,
  parseServiceDomainHost,
  serviceDomainTxtToken,
} from './service-domain-host';
import {
  computeDomainCheckProof,
  domainCheckProofMatches,
  HttpsServiceDomainProber,
} from './service-domain-probe';

const TARGET = 'p-3000-99bb83f9922e4bc787aa11171b8bf594.orbitd.app';
const SERVICE_ID = '99bb83f9-922e-4bc7-87aa-11171b8bf594';
const TOKEN = serviceDomainTxtToken(SERVICE_ID);
const ENTRY_IP = '217.216.108.220';

interface FakeZoneData {
  ns?: DnsRecordQueryResult<string>;
  authNull?: boolean;
  cname?: Record<string, DnsRecordQueryResult<string>>;
  a?: Record<string, DnsRecordQueryResult<string>>;
  aaaa?: Record<string, DnsRecordQueryResult<string>>;
  txt?: Record<string, DnsRecordQueryResult<string>>;
  caa?: Record<string, DnsRecordQueryResult<CaaRecord>>;
}

function fakeResolver(data: FakeZoneData): ServiceDomainDnsResolver {
  const notFound = { status: 'NOT_FOUND' as const };
  const lookup = <T>(map: Record<string, DnsRecordQueryResult<T>> | undefined, host: string): Promise<DnsRecordQueryResult<T>> =>
    Promise.resolve(map?.[host.toLowerCase()] ?? notFound);
  return {
    resolveZoneNs: async () => data.ns ?? { status: 'OK', values: ['ns1.example-dns.net', 'ns2.example-dns.net'] },
    queryAuthoritative: async () => {
      if (data.authNull) return null;
      return {
        cname: (host) => lookup(data.cname, host),
        a: (host) => lookup(data.a, host),
        aaaa: (host) => lookup(data.aaaa, host),
        txt: (host) => lookup(data.txt, host),
        caa: (host) => lookup(data.caa, host),
      };
    },
  };
}

test('serviceDomainConfig hides feature without Cloudflare settings and validates entry IP', () => {
  const warnings: string[] = [];
  const warn = (line: string) => warnings.push(line);

  assert.equal(serviceDomainConfig(() => undefined, warn), null);
  assert.deepEqual(warnings, []);

  // Partial Cloudflare settings -> off with warning
  assert.equal(serviceDomainConfig((k) => (k === SERVICE_DOMAIN_ENV.cloudflareZoneId ? 'zone-1' : undefined), warn), null);
  assert.equal(warnings.length, 1);

  // Entry IP alone without Cloudflare settings -> off with warning
  warnings.length = 0;
  assert.equal(serviceDomainConfig((k) => (k === SERVICE_DOMAIN_ENV.entryIp ? ENTRY_IP : undefined), warn), null);
  assert.equal(warnings.length, 1);

  // Valid Cloudflare settings without entry IP
  warnings.length = 0;
  const cfOnly = serviceDomainConfig((k) => ({
    [SERVICE_DOMAIN_ENV.cloudflareZoneId]: 'zone-1',
    [SERVICE_DOMAIN_ENV.cloudflareApiToken]: 'cf-token-1',
  })[k], warn);
  assert.deepEqual(cfOnly, {
    cloudflareZoneId: 'zone-1',
    cloudflareApiToken: 'cf-token-1',
    entryIp: null,
    entrySecret: null,
  });
  assert.deepEqual(warnings, []);

  // Private entry IP is rejected with warning; public IPv4 is accepted
  const badEntry = serviceDomainConfig((k) => ({
    [SERVICE_DOMAIN_ENV.cloudflareZoneId]: 'zone-1',
    [SERVICE_DOMAIN_ENV.cloudflareApiToken]: 'cf-token-1',
    [SERVICE_DOMAIN_ENV.entryIp]: '127.0.0.1',
  })[k], warn);
  assert.equal(badEntry?.entryIp, null);
  assert.equal(warnings.length, 1);

  warnings.length = 0;
  const full = serviceDomainConfig((k) => ({
    [SERVICE_DOMAIN_ENV.cloudflareZoneId]: 'zone-1',
    [SERVICE_DOMAIN_ENV.cloudflareApiToken]: 'cf-token-1',
    [SERVICE_DOMAIN_ENV.entryIp]: ENTRY_IP,
    [SERVICE_DOMAIN_ENV.entrySecret]: 'entry-secret-123',
  })[k], warn);
  assert.deepEqual(full, {
    cloudflareZoneId: 'zone-1',
    cloudflareApiToken: 'cf-token-1',
    entryIp: ENTRY_IP,
    entrySecret: 'entry-secret-123',
  });
  assert.deepEqual(warnings, []);
});

test('parseServiceDomainHost normalizes URLs, punycode, bare vs prefixed, and refuses §7 forbidden names', () => {
  assert.deepEqual(parseServiceDomainHost('https://App.Example.COM/login?next=/'), {
    host: 'app.example.com',
    apex: 'example.com',
    prefix: 'app',
    isBare: false,
  });
  assert.deepEqual(parseServiceDomainHost('example.com.'), {
    host: 'example.com',
    apex: 'example.com',
    prefix: '',
    isBare: true,
  });
  assert.deepEqual(parseServiceDomainHost('app.example.co.uk'), {
    host: 'app.example.co.uk',
    apex: 'example.co.uk',
    prefix: 'app',
    isBare: false,
  });
  assert.deepEqual(parseServiceDomainHost('example.co.uk'), {
    host: 'example.co.uk',
    apex: 'example.co.uk',
    prefix: '',
    isBare: true,
  });
  // Non-English IDN -> ASCII punycode (§7)
  const idn = parseServiceDomainHost('例え.jp');
  assert.equal(idn.host, 'xn--r8jz45g.jp');
  assert.equal(idn.isBare, true);

  // Refused names (§7): Orbit domains, custom reserved, IPs, public suffixes, wildcards, > 64 chars
  for (const bad of [
    '',
    '   ',
    'localhost',
    'app.orbitd.app',
    'orbitd.app',
    'sub.orbitd.cn',
    'orbitd.io',
    'orbitd.work',
    'app.custom-orbit.example',
    '127.0.0.1',
    '217.216.108.220',
    '[::1]',
    '::1',
    '*.example.com',
    'com',
    'co.uk',
    'github.io',
    'pages.dev',
    `${'a'.repeat(55)}.example.com`, // > 64 chars
    'bad_label.example.com',
    '-leading.example.com',
    'trailing-.example.com',
  ]) {
    assert.throws(
      () => parseServiceDomainHost(bad, ['custom-orbit.example']),
      /./,
      `expected ${JSON.stringify(bad)} to be refused`,
    );
  }
});

test('§4.2 prefixed domain DNS inspection covers every cause and valid path', async () => {
  const base = {
    host: 'app.example.com',
    expectedTarget: TARGET,
    expectedTxtToken: TOKEN,
    entryIp: ENTRY_IP,
    currentlyLiveOnCloudflare: false,
    currentVia: null as 'cloudflare' | 'entry' | null,
  };

  // 1. Valid direct CNAME
  const valid = await inspectServiceDomainDns(fakeResolver({
    cname: { 'app.example.com': { status: 'OK', values: [`${TARGET}.`] } },
  }), base);
  assert.equal(valid.ok, true);
  assert.equal(valid.via, 'cloudflare');
  assert.equal(valid.cause, null);

  // 2. No record
  const noRec = await inspectServiceDomainDns(fakeResolver({}), base);
  assert.equal(noRec.ok, false);
  assert.equal(noRec.cause, 'NO_RECORD');
  assert.match(noRec.message!, /No record found for app\.example\.com yet/);

  // 3. Conflicting A record
  const aRec = await inspectServiceDomainDns(fakeResolver({
    a: { 'app.example.com': { status: 'OK', values: ['203.0.113.5'] } },
  }), base);
  assert.equal(aRec.ok, false);
  assert.equal(aRec.cause, 'CONFLICTING_A_AAAA');
  assert.match(aRec.message!, /203\.0\.113\.5.*Delete that A record, then add the CNAME/);

  // 4. Conflicting AAAA record
  const aaaaRec = await inspectServiceDomainDns(fakeResolver({
    aaaa: { 'app.example.com': { status: 'OK', values: ['2001:db8::5'] } },
  }), base);
  assert.equal(aaaaRec.ok, false);
  assert.equal(aaaaRec.cause, 'CONFLICTING_A_AAAA');
  assert.match(aaaaRec.message!, /Delete that AAAA record/);

  // 5. Cloudflare proxy on (orange cloud) while WAITING_DNS
  const cfProxyWaiting = await inspectServiceDomainDns(fakeResolver({
    a: { 'app.example.com': { status: 'OK', values: ['104.21.12.34', '172.67.150.10'] } },
  }), base);
  assert.equal(cfProxyWaiting.ok, false);
  assert.equal(cfProxyWaiting.cause, 'CLOUDFLARE_PROXY_ON');
  assert.match(cfProxyWaiting.message!, /Cloudflare proxy is on.*DNS only/i);

  // 6. Cloudflare proxy turned on AFTER Live -> harmless (§6.3)
  const cfProxyLive = await inspectServiceDomainDns(fakeResolver({
    a: { 'app.example.com': { status: 'OK', values: ['104.21.12.34', '172.67.150.10'] } },
  }), { ...base, currentlyLiveOnCloudflare: true, currentVia: 'cloudflare' });
  assert.equal(cfProxyLive.ok, true);
  assert.equal(cfProxyLive.via, 'cloudflare');

  // 7. Doubled name (`app.example.com.example.com`)
  const doubled = await inspectServiceDomainDns(fakeResolver({
    cname: { 'app.example.com.example.com': { status: 'OK', values: [TARGET] } },
  }), base);
  assert.equal(doubled.ok, false);
  assert.equal(doubled.cause, 'DOUBLED_NAME');
  assert.match(doubled.message!, /entered twice.*Enter only app/);

  // 8. Wrong CNAME (and CNAME chain refused)
  const wrongCname = await inspectServiceDomainDns(fakeResolver({
    cname: { 'app.example.com': { status: 'OK', values: ['other.host'] } },
  }), base);
  assert.equal(wrongCname.ok, false);
  assert.equal(wrongCname.cause, 'WRONG_CNAME');
  assert.match(wrongCname.message!, /It points to other\.host\. Change it to/);

  const cnameChain = await inspectServiceDomainDns(fakeResolver({
    cname: { 'app.example.com': { status: 'OK', values: ['mid.example.com', TARGET] } },
  }), base);
  assert.equal(cnameChain.ok, false);
  assert.equal(cnameChain.cause, 'WRONG_CNAME');

  // 9. CAA forbids Cloudflare CAs
  const caaForbidden = await inspectServiceDomainDns(fakeResolver({
    cname: { 'app.example.com': { status: 'OK', values: [TARGET] } },
    caa: { 'example.com': { status: 'OK', values: [{ critical: 0, issue: 'amazon.com' }] } },
  }), base);
  assert.equal(caaForbidden.ok, false);
  assert.equal(caaForbidden.cause, 'CAA_FORBIDDEN');
  assert.match(caaForbidden.message!, /example\.com allows certificates only from amazon\.com/);

  // CAA allowing letsencrypt.org passes
  const caaAllowed = await inspectServiceDomainDns(fakeResolver({
    cname: { 'app.example.com': { status: 'OK', values: [TARGET] } },
    caa: { 'example.com': { status: 'OK', values: [{ critical: 0, issue: 'letsencrypt.org; validationmethods=http-01' }] } },
  }), base);
  assert.equal(caaAllowed.ok, true);

  // 10. Zone has no working DNS (NXDOMAIN on NS)
  const noDns = await inspectServiceDomainDns(fakeResolver({
    ns: { status: 'NOT_FOUND' },
  }), base);
  assert.equal(noDns.ok, false);
  assert.equal(noDns.transientError, false);
  assert.equal(noDns.cause, 'NO_WORKING_DNS');
  assert.match(noDns.message!, /has no working DNS yet/);

  // 11. Transient NS error -> transientError: true (NOT a change!)
  const nsErr = await inspectServiceDomainDns(fakeResolver({
    ns: { status: 'ERROR', code: 'ETIMEOUT' },
  }), base);
  assert.equal(nsErr.ok, false);
  assert.equal(nsErr.transientError, true);
  assert.equal(nsErr.cause, 'NS_ERROR');

  const queryErr = await inspectServiceDomainDns(fakeResolver({
    cname: { 'app.example.com': { status: 'ERROR', code: 'SERVFAIL' } },
  }), base);
  assert.equal(queryErr.transientError, true);
  assert.equal(queryErr.cause, 'NS_ERROR');
});

test('§4.8 bare domain DNS inspection covers Cloudflare flattened CNAME, entry A, TXT, extra A/AAAA, CAA, and DNS moves', async () => {
  const base = {
    host: 'example.com',
    expectedTarget: TARGET,
    expectedTxtToken: TOKEN,
    entryIp: ENTRY_IP,
    currentlyLiveOnCloudflare: false,
    currentVia: null as 'cloudflare' | 'entry' | null,
  };
  const cfNs = { status: 'OK' as const, values: ['ada.ns.cloudflare.com', 'bob.ns.cloudflare.com'] };
  const godaddyNs = { status: 'OK' as const, values: ['ns01.domaincontrol.com', 'ns02.domaincontrol.com'] };
  const goodTxt = { '_orbit.example.com': { status: 'OK' as const, values: [`orbit-app=${TOKEN}`] } };

  // 1. Bare domain at Cloudflare: flattened CNAME (CF IPs) + TXT -> via = cloudflare
  const cfBare = await inspectServiceDomainDns(fakeResolver({
    ns: cfNs,
    a: { 'example.com': { status: 'OK', values: ['104.21.40.1', '172.67.200.2'] } },
    txt: goodTxt,
  }), base);
  assert.equal(cfBare.ok, true);
  assert.equal(cfBare.via, 'cloudflare');
  assert.equal(cfBare.routingVerified, true);
  assert.equal(cfBare.txtVerified, true);
  assert.equal(cfBare.dnsProvider?.id, 'cloudflare');

  // 2. Bare domain outside Cloudflare (GoDaddy): A to entryIp + TXT -> via = entry
  const entryBare = await inspectServiceDomainDns(fakeResolver({
    ns: godaddyNs,
    a: { 'example.com': { status: 'OK', values: [ENTRY_IP] } },
    txt: goodTxt,
  }), base);
  assert.equal(entryBare.ok, true);
  assert.equal(entryBare.via, 'entry');
  assert.equal(entryBare.routingVerified, true);
  assert.equal(entryBare.txtVerified, true);
  assert.equal(entryBare.dnsProvider?.id, 'godaddy');

  // 3. A record to entryIp carried along to Cloudflare DNS -> goes on working via entry (§4.8!)
  const carriedEntry = await inspectServiceDomainDns(fakeResolver({
    ns: cfNs,
    a: { 'example.com': { status: 'OK', values: [ENTRY_IP] } },
    txt: goodTxt,
  }), base);
  assert.equal(carriedEntry.ok, true);
  assert.equal(carriedEntry.via, 'entry');

  // 4. Extra A record alongside entryIp -> EXTRA_A_AAAA, routingVerified = false
  const extraA = await inspectServiceDomainDns(fakeResolver({
    ns: godaddyNs,
    a: { 'example.com': { status: 'OK', values: [ENTRY_IP, '198.51.100.9'] } },
    txt: goodTxt,
  }), base);
  assert.equal(extraA.ok, false);
  assert.equal(extraA.cause, 'EXTRA_A_AAAA');
  assert.equal(extraA.routingVerified, false);
  assert.equal(extraA.txtVerified, true);
  assert.deepEqual(extraA.extraRecordsToDelete, ['198.51.100.9']);
  assert.match(extraA.message!, /Leave mail \(MX\) records alone/);

  // 5. Extra AAAA record alongside entryIp -> EXTRA_A_AAAA
  const extraAaaa = await inspectServiceDomainDns(fakeResolver({
    ns: godaddyNs,
    a: { 'example.com': { status: 'OK', values: [ENTRY_IP] } },
    aaaa: { 'example.com': { status: 'OK', values: ['2001:db8::9'] } },
    txt: goodTxt,
  }), base);
  assert.equal(extraAaaa.ok, false);
  assert.equal(extraAaaa.cause, 'EXTRA_A_AAAA');
  assert.deepEqual(extraAaaa.extraRecordsToDelete, ['2001:db8::9']);

  // 6. Missing TXT (with routing already right -> per-record ticks!)
  const missingTxt = await inspectServiceDomainDns(fakeResolver({
    ns: godaddyNs,
    a: { 'example.com': { status: 'OK', values: [ENTRY_IP] } },
  }), base);
  assert.equal(missingTxt.ok, false);
  assert.equal(missingTxt.cause, 'MISSING_TXT');
  assert.equal(missingTxt.routingVerified, true);
  assert.equal(missingTxt.txtVerified, false);

  // 7. Multiple `orbit-app=` TXT records -> MULTIPLE_TXT
  const multiTxt = await inspectServiceDomainDns(fakeResolver({
    ns: godaddyNs,
    a: { 'example.com': { status: 'OK', values: [ENTRY_IP] } },
    txt: { '_orbit.example.com': { status: 'OK', values: [`orbit-app=${TOKEN}`, 'orbit-app=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'] } },
  }), base);
  assert.equal(multiTxt.ok, false);
  assert.equal(multiTxt.cause, 'MULTIPLE_TXT');
  assert.equal(multiTxt.txtVerified, false);

  // 8. Wrong TXT value -> WRONG_TXT
  const wrongTxt = await inspectServiceDomainDns(fakeResolver({
    ns: godaddyNs,
    a: { 'example.com': { status: 'OK', values: [ENTRY_IP] } },
    txt: { '_orbit.example.com': { status: 'OK', values: ['orbit-app=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'] } },
  }), base);
  assert.equal(wrongTxt.ok, false);
  assert.equal(wrongTxt.cause, 'WRONG_TXT');

  // 9. TXT behind a CNAME -> TXT_BEHIND_CNAME
  const txtCname = await inspectServiceDomainDns(fakeResolver({
    ns: godaddyNs,
    a: { 'example.com': { status: 'OK', values: [ENTRY_IP] } },
    cname: { '_orbit.example.com': { status: 'OK', values: ['other.example.net'] } },
  }), base);
  assert.equal(txtCname.ok, false);
  assert.equal(txtCname.cause, 'TXT_BEHIND_CNAME');

  // 10. CAA forbids Let's Encrypt on entry (even when pki.goog is allowed!)
  const entryCaa = await inspectServiceDomainDns(fakeResolver({
    ns: godaddyNs,
    a: { 'example.com': { status: 'OK', values: [ENTRY_IP] } },
    txt: goodTxt,
    caa: { 'example.com': { status: 'OK', values: [{ critical: 0, issue: 'pki.goog' }] } },
  }), base);
  assert.equal(entryCaa.ok, false);
  assert.equal(entryCaa.cause, 'CAA_FORBIDDEN');
  assert.deepEqual(entryCaa.caaAdd, ['letsencrypt.org']);
  assert.match(entryCaa.message!, /Add letsencrypt\.org/);

  // 11. DNS moved from Cloudflare to GoDaddy -> DNS_MOVED_PROVIDER naming GoDaddy
  const movedFromCf = await inspectServiceDomainDns(fakeResolver({
    ns: godaddyNs,
    a: { 'example.com': { status: 'OK', values: ['104.21.40.1'] } },
    txt: goodTxt,
  }), { ...base, currentVia: 'cloudflare' });
  assert.equal(movedFromCf.ok, false);
  assert.equal(movedFromCf.cause, 'DNS_MOVED_PROVIDER');
  assert.match(movedFromCf.message!, /DNS moved to GoDaddy\. Replace the CNAME with an A record/);
});

test('SSRF protection blocks private/reserved IPs in isPublicIp and HttpsServiceDomainProber', async () => {
  for (const priv of [
    '127.0.0.1',
    '127.255.255.254',
    '10.0.0.1',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '::1',
    '::',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    '::ffff:127.0.0.1',
    '::ffff:169.254.169.254',
    '::ffff:10.0.0.5',
  ]) {
    assert.equal(isPublicIp(priv), false, `expected ${priv} to be blocked as non-public`);
  }
  for (const pub of ['1.1.1.1', '8.8.8.8', '217.216.108.220', '104.21.12.34', '2606:4700::1111']) {
    assert.equal(isPublicIp(pub), true, `expected ${pub} to be public`);
  }

  assert.equal(isCloudflareIp('104.21.12.34'), true);
  assert.equal(isCloudflareIp('2606:4700::1'), true);
  assert.equal(isCloudflareIp('217.216.108.220'), false);

  // HttpsServiceDomainProber refuses private IPs and split-horizon (public + private) without connecting
  const proberPrivate = new HttpsServiceDomainProber(async () => [{ address: '169.254.169.254', family: 4 }]);
  const res1 = await proberPrivate.probe('evil.example.com', 'proof');
  assert.equal(res1.ok, false);
  if (!res1.ok) {
    assert.equal(res1.blockedPrivateIp, true);
    assert.equal(res1.kind, 'WRONG_TARGET');
  }

  const proberSplit = new HttpsServiceDomainProber(async () => [
    { address: '217.216.108.220', family: 4 },
    { address: '127.0.0.1', family: 4 },
  ]);
  const res2 = await proberSplit.probe('split.example.com', 'proof');
  assert.equal(res2.ok, false);
  if (!res2.ok) {
    assert.equal(res2.blockedPrivateIp, true);
    assert.equal(res2.kind, 'WRONG_TARGET');
  }

  // DNS lookup failure / empty resolution is classified as NO_ANSWER (never a DNS change)
  const proberLookupFail = new HttpsServiceDomainProber(async () => { throw new Error('EAI_AGAIN'); });
  const resLookupFail = await proberLookupFail.probe('outage.example.com', 'proof');
  assert.equal(resLookupFail.ok, false);
  if (!resLookupFail.ok) assert.equal(resLookupFail.kind, 'NO_ANSWER');

  const proberEmpty = new HttpsServiceDomainProber(async () => []);
  const resEmpty = await proberEmpty.probe('empty.example.com', 'proof');
  assert.equal(resEmpty.ok, false);
  if (!resEmpty.ok) assert.equal(resEmpty.kind, 'NO_ANSWER');

  // HMAC proof helper is bound to both serviceId and host
  const key = Buffer.from('ab'.repeat(32), 'hex');
  const p1 = computeDomainCheckProof(key, SERVICE_ID, 'app.example.com');
  const p2 = computeDomainCheckProof(key, '00000000-0000-0000-0000-000000000001', 'app.example.com');
  const p3 = computeDomainCheckProof(key, SERVICE_ID, 'other.example.com');
  assert.equal(domainCheckProofMatches(p1, p1), true);
  assert.equal(domainCheckProofMatches(p1, p2), false);
  assert.equal(domainCheckProofMatches(p1, p3), false);
});

test('detectDnsProvider recognizes supported providers and §4.4 variable scanner handles single URLs vs lists', () => {
  assert.equal(detectDnsProvider(['ns1.domaincontrol.com'])?.id, 'godaddy');
  assert.equal(detectDnsProvider(['dns1.registrar-servers.com'])?.id, 'namecheap');
  assert.equal(detectDnsProvider(['curitiba.ns.porkbun.com'])?.id, 'porkbun');
  assert.equal(detectDnsProvider(['ns-123.awsdns-15.org'])?.id, 'route53');
  assert.equal(detectDnsProvider(['dns1.hichina.com'])?.id, 'alibaba');
  assert.equal(detectDnsProvider(['f1g1ns1.dnspod.net'])?.id, 'dnspod');
  assert.equal(detectDnsProvider(['ns1.unknown-provider.org']), null);

  const found = findServiceAddressVariables(
    [
      {
        name: 'web',
        preset: null,
        environment: {
          AUTH_URL: `https://${TARGET}/auth/callback?mode=sso`,
          HOME_URL: `https://${TARGET}`,
          ALLOWED_ORIGINS: `https://${TARGET},https://partner.example.net`,
          ALREADY_NEW: 'https://app.example.com/auth',
          UNRELATED: 'https://other.example.org',
        },
      },
      {
        name: 'db',
        preset: 'postgres',
        environment: { IGNORED: `https://${TARGET}` },
      },
    ],
    'app.example.com',
    [TARGET],
  );
  assert.deepEqual(found, [
    {
      component: 'web',
      name: 'AUTH_URL',
      currentValue: `https://${TARGET}/auth/callback?mode=sso`,
      suggestedValue: 'https://app.example.com/auth/callback?mode=sso',
    },
    {
      component: 'web',
      name: 'HOME_URL',
      currentValue: `https://${TARGET}`,
      suggestedValue: 'https://app.example.com',
    },
    {
      component: 'web',
      name: 'ALLOWED_ORIGINS',
      currentValue: `https://${TARGET},https://partner.example.net`,
      suggestedValue: null,
    },
  ]);
});
