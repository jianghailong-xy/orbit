import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { HostResolver } from '../providers/gateway-upstream';
import { openLink } from './dingtalk-images';

const signal = new AbortController().signal;
const answers = (...addresses: string[]): HostResolver => async () => addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));

test('a link is fetched from a public address only, over https, and what is said of a failure never has the link', async () => {
  const asked: string[] = [];
  const refusal = async (link: string, resolve: HostResolver = answers('10.0.0.1')) => {
    const error: Error = await openLink(link, signal, (host) => (asked.push(host), resolve(host))).then(() => assert.fail(`${link} was opened`), (e) => e);
    assert.ok(!error.message.includes('Signature'), error.message);
    return error.message;
  };
  for (const link of ['http://files.example/a?Signature=s', 'https://files.example/a?Signature=s']) assert.match(await refusal(link), /private, loopback or link-local/);
  assert.match(await refusal('https://files.example/a', answers('93.184.216.34', '192.168.1.1')), /192\.168\.1\.1/, 'one bad address refuses the name');
  assert.deepEqual(asked, ['files.example', 'files.example', 'files.example']);
  for (const host of ['127.0.0.1', '169.254.169.254', '[::1]', '[::ffff:10.0.0.1]']) assert.match(await refusal(`http://${host}/a`), /private, loopback or link-local/, host);
  for (const link of ['file:///etc/passwd', 'ftp://files.example/a', '', 'nothing']) assert.match(await refusal(link), /the link is not/, link);
});
