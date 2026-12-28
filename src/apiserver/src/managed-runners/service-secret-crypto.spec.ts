import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { openOwnerSecret, sealOwnerSecret } from '../owner-requests/owner-secret-crypto';
import {
  SERVICE_SECRET_HKDF_INFO,
  assertValidServiceSecretName,
  isValidServiceSecretName,
  openServiceSecret,
  sealServiceSecret,
  serviceSecretAad,
  serviceSecretStoreAvailable,
} from './service-secret-crypto';
import { ServiceSecretStore } from './service-secret-store';

function withKey<T>(key: string | undefined, fn: () => T): T {
  const prev = process.env.PROVIDER_SECRET_KEY;
  if (key === undefined) delete process.env.PROVIDER_SECRET_KEY;
  else process.env.PROVIDER_SECRET_KEY = key;
  try {
    return fn();
  } finally {
    if (prev === undefined) delete process.env.PROVIDER_SECRET_KEY;
    else process.env.PROVIDER_SECRET_KEY = prev;
  }
}

async function withKeyAsync<T>(key: string | undefined, fn: () => Promise<T>): Promise<T> {
  const prev = process.env.PROVIDER_SECRET_KEY;
  if (key === undefined) delete process.env.PROVIDER_SECRET_KEY;
  else process.env.PROVIDER_SECRET_KEY = key;
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env.PROVIDER_SECRET_KEY;
    else process.env.PROVIDER_SECRET_KEY = prev;
  }
}

const KEY = 'test-provider-secret-key-for-service-secrets-32bytes!';
const SECRET_ID = '0196a3c4-0000-7000-8000-000000000001';
const SERVICE_ID = '0196a3c4-0000-7000-8000-000000000002';
const OWNER_ID = '0196a3c4-0000-7000-8000-000000000003';

test('service secret crypto round-trips plaintext, unicode, and empty values with random IVs', () => {
  assert.equal(SERVICE_SECRET_HKDF_INFO, 'orbit:service-secret:v1');
  withKey(KEY, () => {
    assert.equal(serviceSecretStoreAvailable(), true);
    const aad = serviceSecretAad(SECRET_ID, SERVICE_ID, OWNER_ID);
    for (const plaintext of ['', 'sk_live_abc123', 'line1\nline2=val&foo=bar', 'unicode-secret-值-🔑', 'x'.repeat(16_384)]) {
      const sealed1 = sealServiceSecret(plaintext, aad);
      const sealed2 = sealServiceSecret(plaintext, aad);
      assert.notEqual(sealed1, sealed2, 'distinct random IVs produce distinct ciphertexts');
      assert.equal(sealed1.split(':').length, 3);
      if (plaintext.length > 0) assert.equal(sealed1.includes(plaintext), false, 'plaintext never appears in stored ciphertext');
      assert.equal(openServiceSecret(sealed1, aad), plaintext);
      assert.equal(openServiceSecret(sealed2, aad), plaintext);
    }
  });
});

test('wrong AAD (secretId, serviceId, or ownerId) fails authentication', () => {
  withKey(KEY, () => {
    const aad = serviceSecretAad(SECRET_ID, SERVICE_ID, OWNER_ID);
    const sealed = sealServiceSecret('top-secret-token', aad);
    assert.throws(() => openServiceSecret(sealed, serviceSecretAad('0196a3c4-0000-7000-8000-000000000099', SERVICE_ID, OWNER_ID)));
    assert.throws(() => openServiceSecret(sealed, serviceSecretAad(SECRET_ID, '0196a3c4-0000-7000-8000-000000000099', OWNER_ID)));
    assert.throws(() => openServiceSecret(sealed, serviceSecretAad(SECRET_ID, SERVICE_ID, '0196a3c4-0000-7000-8000-000000000099')));
    assert.throws(() => openServiceSecret(sealed, 'different-aad'));
  });
});

test('tampering with IV, auth tag, ciphertext, or format fails authentication', () => {
  withKey(KEY, () => {
    const aad = serviceSecretAad(SECRET_ID, SERVICE_ID, OWNER_ID);
    const sealed = sealServiceSecret('super-secret-value', aad);
    const [ivB64, tagB64, ctB64] = sealed.split(':');
    const flipFirstByte = (b64: string) => {
      const buf = Buffer.from(b64, 'base64');
      buf[0] ^= 0xff;
      return buf.toString('base64');
    };
    assert.throws(() => openServiceSecret([flipFirstByte(ivB64), tagB64, ctB64].join(':'), aad), 'tampered IV');
    assert.throws(() => openServiceSecret([ivB64, flipFirstByte(tagB64), ctB64].join(':'), aad), 'tampered auth tag');
    assert.throws(() => openServiceSecret([ivB64, tagB64, flipFirstByte(ctB64)].join(':'), aad), 'tampered ciphertext');
    assert.throws(() => openServiceSecret('not-valid', aad), 'malformed format');
    assert.throws(() => openServiceSecret(`${ivB64}:${tagB64}:${ctB64}:extra`, aad), 'extra segments');
    assert.throws(() => openServiceSecret(`${Buffer.from('short').toString('base64')}:${tagB64}:${ctB64}`, aad), 'short IV');
  });
});

test('domain separation: service secret key is isolated from owner-request secret key and other master keys', () => {
  const aad = serviceSecretAad(SECRET_ID, SERVICE_ID, OWNER_ID);
  const serviceSealed = withKey(KEY, () => sealServiceSecret('domain-check', aad));
  const ownerSealed = withKey(KEY, () => sealOwnerSecret('domain-check', aad));

  withKey(KEY, () => {
    assert.throws(() => openOwnerSecret(serviceSealed, aad), 'service ciphertext cannot open under owner-secret domain');
    assert.throws(() => openServiceSecret(ownerSealed, aad), 'owner-secret ciphertext cannot open under service-secret domain');
  });
  withKey('another-master-key-entirely', () => {
    assert.throws(() => openServiceSecret(serviceSealed, aad), 'wrong PROVIDER_SECRET_KEY fails');
  });
  withKey(undefined, () => {
    assert.equal(serviceSecretStoreAvailable(), false);
    assert.throws(() => sealServiceSecret('x', aad), /PROVIDER_SECRET_KEY/);
    assert.throws(() => openServiceSecret(serviceSealed, aad), /PROVIDER_SECRET_KEY/);
  });
});

test('secret name validation enforces ^[A-Z][A-Z0-9_]{0,63}$', () => {
  for (const good of ['A', 'DATABASE_URL', 'STRIPE_KEY_2', 'A' + 'Z0_'.repeat(21)]) {
    assert.equal(isValidServiceSecretName(good), true, good);
    assert.doesNotThrow(() => assertValidServiceSecretName(good));
  }
  for (const bad of ['', 'a', 'db_url', '1KEY', '_KEY', 'API-KEY', 'API KEY', 'API.KEY', 'A' + '0'.repeat(64)]) {
    assert.equal(isValidServiceSecretName(bad), false, JSON.stringify(bad));
    assert.throws(() => assertValidServiceSecretName(bad));
  }
});

test('ServiceSecretStore is write-only on all public methods and only decryptForSupervisor opens rows with matching AAD', async () => {
  type Row = { id: string; serviceId: string; ownerId: string; component: string; name: string; managed?: boolean; valueEnc: string; createdAt: Date; updatedAt: Date };
  const rows = new Map<string, Row>();
  const keyOf = (row: Pick<Row, 'serviceId' | 'component' | 'name'>) => `${row.serviceId}:${row.component}:${row.name}`;
  // As the database answers: the fields selected and no other.
  const pick = (row: Row, select: Record<string, true>) => Object.fromEntries(Object.keys(select).map((key) => [key, row[key as keyof Row]]));
  const fakeDb = {
    managedServiceSecret: {
      findUnique: async ({ where }: any) => {
        const row = rows.get(keyOf(where.serviceId_component_name));
        return row ? { id: row.id } : null;
      },
      create: async ({ data, select }: any) => {
        const now = new Date();
        const row: Row = { ...data, createdAt: now, updatedAt: now };
        rows.set(keyOf(row), row);
        return pick(row, select);
      },
      update: async ({ where, data, select }: any) => {
        const found = [...rows.values()].find((r) => r.id === where.id)!;
        const updated: Row = { ...found, ...data, updatedAt: new Date() };
        rows.set(keyOf(updated), updated);
        return pick(updated, select);
      },
      findMany: async ({ where, select }: any) =>
        [...rows.values()]
          .filter((r) => r.serviceId === where.serviceId && r.ownerId === where.ownerId && (where.managed === undefined || Boolean(r.managed) === where.managed))
          .sort((a, b) => a.name.localeCompare(b.name)).map((row) => pick(row, select)),
      deleteMany: async ({ where }: any) => {
        const k = keyOf(where);
        const existing = rows.get(k);
        if (existing && existing.ownerId === where.ownerId) {
          rows.delete(k);
          return { count: 1 };
        }
        return { count: 0 };
      },
    },
  };
  const store = new ServiceSecretStore(fakeDb as any);
  const secretValue = 'ghp_WriteOnlySecretValue987654321';

  await withKeyAsync(KEY, async () => {
    const put = await store.putSecret({ serviceId: SERVICE_ID, ownerId: OWNER_ID, component: 'web', name: 'GITHUB_TOKEN', plaintext: secretValue });
    assert.deepEqual(Object.keys(put).sort(), ['component', 'createdAt', 'id', 'name', 'serviceId', 'updatedAt']);
    assert.equal(JSON.stringify(put).includes(secretValue), false, 'putSecret never returns plaintext');
    assert.equal('valueEnc' in put, false, 'putSecret never returns ciphertext');

    const listed = await store.listSecrets({ serviceId: SERVICE_ID, ownerId: OWNER_ID });
    assert.equal(listed.length, 1);
    assert.deepEqual(Object.keys(listed[0]).sort(), ['component', 'createdAt', 'id', 'name', 'serviceId', 'updatedAt']);
    assert.equal(JSON.stringify(listed).includes(secretValue), false, 'listSecrets never returns plaintext');

    const statuses = await store.secretStatuses({
      serviceId: SERVICE_ID,
      ownerId: OWNER_ID,
      required: [{ component: 'web', name: 'GITHUB_TOKEN' }, { component: 'db', name: 'GITHUB_TOKEN' }],
    });
    assert.deepEqual(statuses, [
      { component: 'web', name: 'GITHUB_TOKEN', set: true },
      { component: 'db', name: 'GITHUB_TOKEN', set: false },
    ]);

    // Stored ciphertext never contains plaintext and decrypts only via decryptForSupervisor.
    const storedRow = rows.get(keyOf({ serviceId: SERVICE_ID, component: 'web', name: 'GITHUB_TOKEN' }))!;
    assert.equal(storedRow.valueEnc.includes(secretValue), false);
    const decrypted = await store.decryptForSupervisor({ serviceId: SERVICE_ID, ownerId: OWNER_ID });
    assert.deepEqual(decrypted, { web: { GITHUB_TOKEN: secretValue } });

    // Replacing keeps the same row id and updates ciphertext.
    const updatedValue = 'ghp_RotatedSecretValue123456';
    const put2 = await store.putSecret({ serviceId: SERVICE_ID, ownerId: OWNER_ID, component: 'web', name: 'GITHUB_TOKEN', plaintext: updatedValue });
    assert.equal(put2.id, put.id);
    assert.deepEqual(await store.decryptForSupervisor({ serviceId: SERVICE_ID, ownerId: OWNER_ID }), { web: { GITHUB_TOKEN: updatedValue } });

    // Invalid names are rejected.
    await assert.rejects(
      store.putSecret({ serviceId: SERVICE_ID, ownerId: OWNER_ID, component: 'web', name: 'bad-name', plaintext: 'x' }),
      /Secret names must match/,
    );

    // A preset's password is made once, for its component alone, and no list, status or delete reaches it.
    const database = { serviceId: SERVICE_ID, ownerId: OWNER_ID, component: 'db' };
    await store.makeDatabasePassword(database);
    const made = (await store.decryptForSupervisor(database)).db.POSTGRES_PASSWORD;
    assert.match(made, /^[A-Za-z0-9_-]{32}$/);
    await store.makeDatabasePassword(database);
    assert.equal((await store.decryptForSupervisor(database)).db.POSTGRES_PASSWORD, made);
    assert.deepEqual((await store.listSecrets(database)).map(({ name }) => name), ['GITHUB_TOKEN']);
    assert.deepEqual(await store.secretStatuses({ ...database, required: [{ component: 'db', name: 'POSTGRES_PASSWORD' }] }), [{ component: 'db', name: 'POSTGRES_PASSWORD', set: false }]);

    // Another owner cannot read or delete.
    assert.deepEqual(await store.listSecrets({ serviceId: SERVICE_ID, ownerId: randomUUID() }), []);
    assert.deepEqual(await store.deleteSecret({ serviceId: SERVICE_ID, ownerId: randomUUID(), component: 'web', name: 'GITHUB_TOKEN' }), { deleted: false });
    assert.deepEqual(await store.deleteSecret({ serviceId: SERVICE_ID, ownerId: OWNER_ID, component: 'web', name: 'GITHUB_TOKEN' }), { deleted: true });
    assert.deepEqual(await store.listSecrets({ serviceId: SERVICE_ID, ownerId: OWNER_ID }), []);
  });
});
